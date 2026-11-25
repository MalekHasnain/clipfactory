// Runs the real server on a private port with a private jobs folder and key file,
// then checks the rules that keep it safe: this computer only, this page only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir, networkInterfaces } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createJobFolders, writeJson } from '../lib/storage.mjs';
import { waitUntil } from './helpers.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GROQ = `gsk_${'a'.repeat(30)}`;
let server;
let port;
let dataDir;

// A raw request, so headers such as Host and Origin can be set exactly.
function request({ method = 'GET', path: p = '/', headers = {}, body = null, host = '127.0.0.1' }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, method, path: p, headers }, (res) => {
      let data = '';
      res.on('data', (d) => (data += d));
      res.on('end', () => resolve({ status: res.statusCode, text: data }));
    });
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}
const postJson = (p, obj, headers = {}) => request({ method: 'POST', path: p, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(obj) });
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const n = s.address().port; s.close(() => resolve(n)); }); });

before(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'cf-server-test-'));
  port = await freePort();
  server = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, CLIPFACTORY_PORT: String(port), CLIPFACTORY_DATA_DIR: dataDir, CLIPFACTORY_ENV_FILE: path.join(dataDir, 'keys.env'), CLIPFACTORY_WORK_DIR: path.join(dataDir, 'work'), CLIPFACTORY_CACHE_DIR: path.join(dataDir, 'cache'), CLIPFACTORY_NO_OPEN: '1' },
  });
  await waitUntil(async () => { try { return (await request({ path: '/api/state' })).status === 200; } catch { return false; } }, { tries: 40, message: 'the test server did not start' });
});

after(async () => {
  server.kill();
  await rm(dataDir, { recursive: true, force: true });
});

test('the page is served', async () => {
  const r = await request({ path: '/' });
  assert.equal(r.status, 200);
  assert.match(r.text, /<title>ClipFactory/);
  assert.equal((await request({ path: '/nope' })).status, 404);
});

const jsonOf = async (p) => JSON.parse((await request({ path: p })).text);

test('with no key saved the app says so and refuses to start a job', async () => {
  const state = await jsonOf('/api/state');
  assert.equal(state.hasKey, false);
  assert.equal(state.job, null);
  assert.equal(state.dataDir, dataDir);
  const bad = await postJson('/api/job', { url: 'https://www.youtube.com/watch?v=abcdefghijk', clipsWanted: 3, minLen: 20, maxLen: 60 });
  assert.equal(bad.status, 400);
  assert.match(JSON.parse(bad.text).error, /No AI key saved yet/);
  assert.equal((await jsonOf('/api/state')).job, null); // nothing half-started
});

test('job requests are checked before anything starts', async () => {
  const notAVideo = path.join(dataDir, 'somefile.txt');
  await writeFile(notAVideo, 'hello');
  const check = async (body, expected) => {
    const r = await postJson('/api/job', body);
    assert.equal(r.status, 400);
    assert.match(JSON.parse(r.text).error, expected);
  };
  await check({ url: 'not a link' }, /valid YouTube link/);
  await check({ url: 'https://example.com/watch?v=1' }, /valid YouTube link/);
  await check({ localPath: '/definitely/not/here.mp4' }, /File not found/);
  await check({ localPath: notAVideo }, /does not look like a video file/);
  await check({ url: 'https://youtu.be/abcdefghijk', minLen: 60, maxLen: 30 }, /Max seconds" must be bigger/);
  assert.equal((await jsonOf('/api/state')).job, null);
});

test('requests with a wrong Host header (other devices, fake names) are blocked', async () => {
  for (const host of ['evil.example', `192.168.1.5:${port}`, 'localhost.evil.com']) {
    const r = await request({ path: '/api/state', headers: { Host: host } });
    assert.equal(r.status, 403, host);
  }
  assert.equal((await request({ path: '/api/state', headers: { Host: `localhost:${port}` } })).status, 200);
});

test('requests coming from another website are blocked', async () => {
  const r = await postJson('/api/job', { url: 'https://youtu.be/abcdefghijk' }, { Origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  const key = await postJson('/api/key', { key: GROQ }, { Origin: 'https://evil.example' });
  assert.equal(key.status, 403);
  assert.equal((await postJson('/api/key', { key: GROQ }, { Origin: `http://localhost:${port}` })).status, 200);
});

test('form-style posts from other pages (not JSON) are refused', async () => {
  const r = await request({ method: 'POST', path: '/api/job', headers: { 'Content-Type': 'text/plain' }, body: '{"url":"https://youtu.be/abcdefghijk"}' });
  assert.equal(r.status, 415);
  assert.equal((await postJson('/api/job', 'just a string')).status, 400);
  assert.equal((await request({ method: 'POST', path: '/api/job', headers: { 'Content-Type': 'application/json' }, body: '{broken' })).status, 400);
});

test('"open folder" only ever opens the ClipFactory folder or a real job folder inside it', async () => {
  for (const body of [{ number: '../..' }, { number: 'abc' }, { number: 1.5 }, { number: -3 }]) {
    assert.equal((await postJson('/api/open', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await postJson('/api/open', { number: 999 })).status, 404);
  // a field the app does not know is ignored: only the jobs folder itself is opened, never the path that was sent
  const sneaky = JSON.parse((await postJson('/api/open', { path: '/Applications' })).text);
  assert.equal(sneaky.opened, dataDir);
  assert.equal((JSON.parse((await postJson('/api/open', {})).text)).opened, dataDir);
});

test('the jobs list comes from the jobs folder', async () => {
  const one = path.join(dataDir, '001 - GTA 6 - ALL ENDINGS');
  await createJobFolders(one);
  await writeJson(path.join(one, 'job info', 'job.json'), { title: 'GTA 6 - ALL ENDINGS', status: 'done', created: '2026-11-24T21:28:19.000Z', videoId: 'abc' });
  await writeFile(path.join(one, 'clips', 'GTA 6 One.mp4'), 'x');
  const jobs = JSON.parse((await request({ path: '/api/jobs' })).text).jobs;
  assert.deepEqual(jobs.map((j) => [j.number, j.title, j.clips]), [[1, 'GTA 6 - ALL ENDINGS', 1]]);
  assert.equal(JSON.parse((await postJson('/api/open', { number: 1 })).text).opened, one); // a real job number opens that job folder
  await rm(one, { recursive: true, force: true });
});

test('saving a key keeps keys that are already there', async () => {
  const envFile = path.join(dataDir, 'keys.env');
  await writeFile(envFile, 'ZAI_API_KEY=dummy-zai\n');
  assert.equal((await postJson('/api/key', { key: GROQ })).status, 200);
  const text = await readFile(envFile, 'utf8');
  assert.match(text, /^ZAI_API_KEY=dummy-zai$/m);
  assert.match(text, new RegExp(`^GROQ_API_KEY=${GROQ}$`, 'm'));
  const state = JSON.parse((await request({ path: '/api/state' })).text);
  assert.deepEqual([state.hasKey, state.hasZai, state.hasGroq], [true, true, true]);
  const bad = await postJson('/api/key', { key: 'hello' });
  assert.equal(bad.status, 400);
  assert.match(JSON.parse(bad.text).error, /does not look like an AI key/);
});

test('the app cannot be reached from other devices on the network', async (t) => {
  const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  if (!lan) return t.skip('this computer has no network address right now');
  await assert.rejects(
    () => request({ host: lan, path: '/' }),
    (e) => ['ECONNREFUSED', 'EHOSTUNREACH', 'ETIMEDOUT', 'ENETUNREACH'].includes(e.code),
  );
});
