// ONE COMPLETE JOB, start to finish, through the real server and the real AI service.
//
// This test is not part of the normal run, because it needs the network, a real AI key in the
// app's .env, the Mac's spoken voice and the Whisper model. Run it on purpose:
//     CLIPFACTORY_E2E=1 node --test tests/e2e.job.test.mjs
// It uses private folders only (jobs, temp, transcript cache) — the real jobs folder,
// the real temp folder and the real transcript cache are never touched, and no key is printed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { waitUntil, makeTestVideo } from './helpers.mjs';

const ON = process.env.CLIPFACTORY_E2E === '1';
const MAC = process.platform === 'darwin';
const skip = ON ? (MAC ? false : 'needs macOS (it uses the spoken voice "say")') : 'not switched on — run with CLIPFACTORY_E2E=1 (real AI service, network, Whisper)';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SPEECH = 'Welcome back to the channel. Today we are going to look at how habits form in the brain, why they are so hard to break, and three simple ways to build a better one. First, every habit has a cue, a routine and a reward. Second, the brain loves shortcuts and will always pick the easy path. Third, change the cue and you change the habit. Thanks for watching, and I will see you in the next video.';

let dir;
let server;
let base;
let speechVideo;
const state = async () => (await fetch(`${base}/api/state`)).json();
const post = async (p, body) => (await fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
const waitForJob = async (label, seconds = 240) => {
  const t0 = Date.now();
  let seen = 0;
  for (;;) {
    const { job } = await state();
    if (!job) throw new Error(`${label}: no job`);
    for (const l of job.log.slice(seen)) console.log(`      ${l}`);
    seen = job.log.length;
    if (job.status !== 'running') return job;
    if (Date.now() - t0 > seconds * 1000) throw new Error(`${label}: still running after ${seconds}s`);
    await new Promise((r) => setTimeout(r, 1000));
  }
};

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'cf-e2e-'));
  // a real little video with real speech: the Mac's voice + a moving test pattern
  const aiff = path.join(dir, 'speech.aiff');
  execFileSync('say', ['-v', 'Samantha', '-o', aiff, SPEECH]);
  speechVideo = path.join(dir, 'my recording 2026-11-25.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-i', aiff, '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', speechVideo]);
  await makeTestVideo(path.join(dir, 'only beeps.mp4'), { seconds: 8 });
  const port = await new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const n = s.address().port; s.close(() => resolve(n)); }); });
  server = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, CLIPFACTORY_PORT: String(port), CLIPFACTORY_DATA_DIR: path.join(dir, 'jobs'), CLIPFACTORY_WORK_DIR: path.join(dir, 'work'), CLIPFACTORY_CACHE_DIR: path.join(dir, 'cache'), CLIPFACTORY_NO_OPEN: '1' } });
  server.stderr.on('data', (d) => console.log(`      [server] ${String(d).trim()}`));
  base = `http://127.0.0.1:${port}`;
  await waitUntil(async () => { try { return (await fetch(`${base}/api/state`)).ok; } catch { return false; } }, { tries: 60, message: 'the test server did not start' });
  const s = await state();
  assert.equal(s.dataDir, path.join(dir, 'jobs'), 'the test must use the private jobs folder');
  console.log(`      setup: AI Z.AI ${s.hasZai ? 'yes' : 'NO'} · Groq ${s.hasGroq ? 'yes' : 'no'} · Whisper on this Mac ${s.whisper ? 'yes' : 'NO'}`);
  assert.ok(s.hasKey && s.whisper, 'needs a real AI key and Whisper on this Mac');
});

after(async () => {
  if (server) server.kill();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('a whole job with a local recording: speech → moments → keyword titles → clips → packs → record', { skip }, async () => {
  const started = await post('/api/job', { localPath: speechVideo, topic: 'habit psychology', clipsWanted: 2, minLen: 5, maxLen: 15 });
  assert.equal(started.ok, true, started.error);
  const job = await waitForJob('speech job');
  console.log(`      result: ${job.status} · ${job.clips.length} clips · ${job.seconds ?? ''}${job.error ? ' · ' + job.error : ''}`);

  assert.equal(job.status, 'done', job.error);
  assert.ok(job.clips.length >= 1 && job.clips.length <= 2);
  assert.equal(job.clipsRequested, 2);
  assert.equal(job.number, 1); // the first job in a new jobs folder
  const folder = path.join(dir, 'jobs', job.folderName);
  assert.match(job.folderName, /^001 - my recording 2026-11-25$/); // number + the video's name
  assert.equal(job.folder, folder);

  // the five sub-folders, and only those
  assert.deepEqual((await readdir(folder)).sort(), ['clips', 'downloads', 'job info', 'transcripts', 'upload pack']);
  const clipFiles = (await readdir(path.join(folder, 'clips'))).sort();
  assert.equal(clipFiles.length, job.clips.length);
  assert.ok(clipFiles.every((f) => f.endsWith('.mp4') && !/\.tmp/.test(f)));
  for (const c of job.clips) {
    // the title IS the file name; keyword first; 20–60 characters; hook titles, description and tags
    assert.equal(path.basename(c.file), `${c.title}.mp4`);
    assert.ok(!/[\\/:*?"<>|]/.test(c.title), `the title holds a sign a file name cannot hold: ${c.title}`);
    assert.ok(c.title.length >= 20 && c.title.length <= 60, `title length ${c.title.length}: ${c.title}`);
    assert.ok(/habit/i.test(c.title.toLowerCase()), `title should carry the keyword: ${c.title}`);
    assert.ok(c.altTitles.length >= 1 && c.altTitles.length <= 4);
    assert.ok(c.description.length >= 20 && c.tags.length >= 3 && c.tags.join(', ').length <= 500);
    assert.ok(c.hashtags.length >= 1 && c.hashtags.every((h) => /^#[\p{L}\p{N}]+$/u.test(h)));
    assert.ok(c.seconds >= 5 && c.seconds <= 16, `clip length ${c.seconds}s`);
    const { probeFile } = await import('../lib/video.mjs');
    const made = await probeFile(path.join(folder, c.file));
    assert.ok(Math.abs(made.duration - c.seconds) < 1.5, 'the clip file is a real video of the right length');
    assert.deepEqual([made.width, made.height], [1080, 1920], 'a Short is a vertical 1080×1920 video');
    const pack = await readFile(path.join(folder, 'upload pack', `${path.basename(c.file, '.mp4')}.txt`), 'utf8');
    for (const part of [c.title, 'MORE HOOK TITLES', 'DESCRIPTION', 'TAGS', 'HASHTAGS', 'Time in the source video:']) assert.ok(pack.includes(part), `pack is missing ${part}`);
  }
  assert.equal(new Set(job.clips.map((c) => c.title.toLowerCase())).size, job.clips.length); // unique titles
  const packFiles = (await readdir(path.join(folder, 'upload pack'))).sort();
  assert.ok(packFiles.includes('ALL CLIPS.txt') && packFiles.includes('upload pack.csv'));
  assert.equal(packFiles.length, job.clips.length + 2);
  for (let i = 1; i < job.clips.length; i++) assert.ok(job.clips[i].start >= job.clips[i - 1].end, 'clips do not overlap');

  // the transcript is real speech with times
  const transcript = (await readFile(path.join(folder, 'transcripts', 'transcript.txt'), 'utf8')).trim().split('\n');
  assert.ok(transcript.length >= 4 && /^\[\d+:\d\d\] /.test(transcript[0]));
  assert.ok(/habit/i.test(transcript.join(' ')), 'the transcript contains what was said');
  assert.ok((await readdir(path.join(folder, 'transcripts'))).sort().join() === 'transcript.json,transcript.srt,transcript.txt');
  assert.deepEqual(await readdir(path.join(folder, 'downloads')), []); // a local file: nothing downloaded

  // the record and the log
  const meta = JSON.parse(await readFile(path.join(folder, 'job info', 'job.json'), 'utf8'));
  assert.equal(meta.status, 'done');
  assert.equal(meta.number, 1);
  assert.deepEqual(meta.keywords && [meta.keywords.main.toLowerCase()], ['habit psychology']);
  assert.equal(meta.clips.length, job.clips.length);
  assert.ok(meta.started && meta.finished && meta.transcript.words >= 40);
  assert.ok(!JSON.stringify(meta).includes('gsk_') && !/Bearer/.test(JSON.stringify(meta)), 'no key in the record');
  const log = await readFile(path.join(folder, 'job info', 'log.txt'), 'utf8');
  assert.match(log, /Reading video info/);
  assert.match(log, /Transcribing on this Mac with Whisper/);
  assert.match(log, /DONE — \d+ clips? saved in:/);
  assert.deepEqual(await readdir(path.join(dir, 'work')), []); // no temp files left
});

test('a video in which nobody speaks: a clear message, the empty job folder removed, the failure logged', { skip }, async () => {
  const started = await post('/api/job', { localPath: path.join(dir, 'only beeps.mp4'), clipsWanted: 1, minLen: 3, maxLen: 6 });
  assert.equal(started.ok, true, started.error);
  const job = await waitForJob('silent job', 120);
  console.log(`      result: ${job.status} · ${job.error || ''}`);
  assert.equal(job.status, 'error');
  assert.match(job.error, /No speech was found in this video/);
  assert.equal(job.clips.length, 0);
  assert.equal(job.folder, null); // nothing worth keeping
  assert.deepEqual((await readdir(path.join(dir, 'jobs'))).filter((n) => /^002 /.test(n)), []); // no empty job folder left
  assert.match(await readFile(path.join(dir, 'jobs', 'failed jobs log.txt'), 'utf8'), /No speech was found/);
  assert.deepEqual(await readdir(path.join(dir, 'work')), []);
  // an empty transcript is not kept: the next try transcribes again instead of repeating the failure
  const again = await post('/api/job', { localPath: path.join(dir, 'only beeps.mp4'), clipsWanted: 1, minLen: 3, maxLen: 6 });
  assert.equal(again.ok, true);
  const second = await waitForJob('silent job again', 120);
  assert.ok(second.log.some((l) => /Transcribing on this Mac/.test(l)), 'it transcribed again, it did not reuse an empty transcript');
  assert.equal(second.status, 'error');
});

test('requests that cannot start a job are refused before anything happens', { skip }, async () => {
  assert.match((await post('/api/job', { url: 'not a link' })).error, /valid YouTube link/);
  assert.match((await post('/api/job', { localPath: path.join(dir, 'nope.mp4') })).error, /File not found/);
  assert.match((await post('/api/job', { localPath: speechVideo, minLen: 60, maxLen: 30 })).error, /must be bigger/);
  const { job } = await state();
  assert.equal(job.status, 'error'); // the last job is still shown; nothing half-started
  const jobs = (await (await fetch(`${base}/api/jobs`)).json()).jobs;
  assert.deepEqual(jobs.map((j) => j.number), [1]);
  assert.equal(jobs[0].clips, (await readdir(path.join(dir, 'jobs', jobs[0].folder, 'clips'))).length);
});
