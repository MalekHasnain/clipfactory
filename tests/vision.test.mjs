// The picture look-up for quiet clips — tried with the real ffmpeg on a small test video and a
// stand-in AI service (so no real key and no network are needed).
//
// Rule for this test: NO app file is imported on top. App files read their settings the moment
// they load, so everything is redirected to private places FIRST.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeTestVideo } from './helpers.mjs';

const ZAI_KEY = 'dummy-zai-key-for-vision';
const standIn = { replies: [], seen: [] };
let server;
let dir;
const privatePaths = async () => {
  const config = await import('../lib/config.mjs');
  assert.equal(config.ENV_FILE, path.join(dir, 'keys.env'), 'keys must come from the private test file');
};

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'cf-vision-test-'));
  await writeFile(path.join(dir, 'keys.env'), `ZAI_API_KEY=${ZAI_KEY}\n`);
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      standIn.seen.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: standIn.replies.shift() ?? 'A colourful test pattern.' } }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.CLIPFACTORY_ENV_FILE = path.join(dir, 'keys.env');
  process.env.CLIPFACTORY_ZAI_BASE = `http://127.0.0.1:${server.address().port}/zai/chat/completions`;
  process.env.CLIPFACTORY_AI_WAIT_MS = '20';
  process.env.CLIPFACTORY_CACHE_DIR = path.join(dir, 'cache');
});
after(async () => { if (server) server.close(); if (dir) await rm(dir, { recursive: true, force: true }); });

const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const speech = (start, end, n) => ({ start, end, text: words(n) });

test('only quiet clips are looked at; an almost silent one gets two frames', async () => {
  await privatePaths();
  const { lookAtQuietClips, MIN_WORDS_FOR_PICTURE } = await import('../lib/vision.mjs');
  const sourceFile = await makeTestVideo(path.join(dir, 'video.mp4'), { seconds: 9 });
  const work = path.join(dir, 'work');
  const segments = [speech(0, 3, 40), speech(3, 6, 10), speech(6, 9, 2)];
  const clips = [{ start: 0, end: 3, visual: null }, { start: 3, end: 6, visual: null }, { start: 6, end: 9, visual: null }];
  const phases = [];
  const logs = [];
  await lookAtQuietClips({ clips, segments, sourceFile, work, log: (m) => logs.push(m), setPhase: (p) => phases.push(p) });

  assert.equal(clips[0].visual, null); // plenty of speech: no picture needed
  assert.equal(clips[1].visual, 'A colourful test pattern.');
  assert.equal(clips[2].visual, 'A colourful test pattern.');
  assert.equal(standIn.seen.length, 2);
  assert.equal(standIn.seen[0].messages[0].content.filter((c) => c.type === 'image_url').length, 1);
  assert.equal(standIn.seen[1].messages[0].content.filter((c) => c.type === 'image_url').length, 2);
  assert.equal(standIn.seen[0].model, 'glm-4.6v');
  assert.equal(MIN_WORDS_FOR_PICTURE, 30);
  assert.ok((await readdir(path.join(work, 'frames'))).length >= 3);
  assert.ok(phases.some((p) => /looking at clip pictures \(2\/2\)/.test(p)));
  assert.ok(logs.some((l) => /Looking at the picture of 2 clips with little speech/.test(l)));
  assert.ok(!logs.some((l) => l.includes(ZAI_KEY)));
});

test('nothing to look at → no request; an unclear picture → no description; an unreadable video → nothing broken', async () => {
  await privatePaths();
  const { lookAtQuietClips } = await import('../lib/vision.mjs');
  const sourceFile = path.join(dir, 'video.mp4');
  standIn.replies = [];
  standIn.seen = [];
  const loud = [{ start: 0, end: 3, visual: null }];
  await lookAtQuietClips({ clips: loud, segments: [speech(0, 3, 40)], sourceFile, work: path.join(dir, 'w2'), log: () => {} });
  assert.equal(loud[0].visual, null);
  assert.equal(standIn.seen.length, 0); // plenty of speech everywhere: the service is not asked at all

  standIn.replies.push('Unclear what is shown.');
  const unclear = [{ start: 0, end: 3, visual: null }];
  await lookAtQuietClips({ clips: unclear, segments: [speech(0, 3, 4)], sourceFile, work: path.join(dir, 'w3'), log: () => {} });
  assert.equal(unclear[0].visual, null);

  // a video file that cannot be read: no frame, so nothing is asked and nothing is broken
  const broken = [{ start: 0, end: 3, visual: null }];
  const logs = [];
  const before = standIn.seen.length;
  await lookAtQuietClips({ clips: broken, segments: [speech(0, 3, 4)], sourceFile: path.join(dir, 'no-such-video.mp4'), work: path.join(dir, 'w4'), log: (m) => logs.push(m) });
  assert.equal(broken[0].visual, null);
  assert.equal(standIn.seen.length, before);
  assert.ok(logs.some((l) => /Picture look-up done for 0 of 1 clips/.test(l)));
});

test('without a Z.AI key the pictures are skipped (tried in a separate program with an empty key file)', async () => {
  const noKeys = path.join(dir, 'nokeys.env');
  await writeFile(noKeys, 'X=1\n');
  const script = [
    `import { lookAtQuietClips } from ${JSON.stringify(new URL('../lib/vision.mjs', import.meta.url).href)};`,
    `const clips = [{ start: 0, end: 3, visual: null }];`,
    `await lookAtQuietClips({ clips, segments: [{ start: 0, end: 3, text: 'a b c d' }], sourceFile: ${JSON.stringify(path.join(dir, 'video.mp4'))}, work: ${JSON.stringify(path.join(dir, 'w5'))}, log: () => {} });`,
    `console.log('VISUAL: ' + clips[0].visual);`,
  ].join('\n');
  standIn.seen = [];
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...process.env, CLIPFACTORY_ENV_FILE: noKeys } });
  assert.match(out, /VISUAL: null/);
  assert.equal(standIn.seen.length, 0); // no request was made
});
