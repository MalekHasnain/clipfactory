// The video tools with the real ffmpeg / ffprobe of this computer, on small test videos made
// for the test. Nothing is downloaded and nothing outside a private temp folder is touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, rename, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeTestVideo } from './helpers.mjs';

const video = await import('../lib/video.mjs');
const { probeFile, cutLocal, grabFrame, makePlayable, downloadVideo, downloadAudio, cutSection, VIDEO_RE, YOUTUBE_RE, QUALITIES } = video;
let dir;
before(async () => { dir = await mkdtemp(path.join(tmpdir(), 'cf-video-test-')); });
after(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

test('what counts as a video file and as a YouTube link; the quality choices', () => {
  for (const f of ['a.mp4', 'b.MKV', 'c.mov', 'd.flv', 'e.ts', 'f.webm', 'g.avi', 'h.m4v']) assert.ok(VIDEO_RE.test(f), f);
  for (const f of ['a.txt', 'a.mp3', 'a.zip', 'video.mp4.exe']) assert.ok(!VIDEO_RE.test(f), f);
  for (const u of ['https://www.youtube.com/watch?v=abc', 'https://youtu.be/abc', 'https://youtube.com/live/abc', 'https://m.youtube.com/watch?v=abc']) assert.ok(YOUTUBE_RE.test(u), u);
  for (const u of ['https://example.com/watch?v=abc', 'not a link', 'https://www.youtube.com.evil.com/x']) assert.ok(!YOUTUBE_RE.test(u), u);
  assert.deepEqual([...QUALITIES], [1080, 720, 480]);
});

test('facts of a video file: length, picture size, sound format', async () => {
  const file = await makeTestVideo(path.join(dir, 'probe.mp4'), { seconds: 5, width: 640, height: 360 });
  const p = await probeFile(file);
  assert.ok(Math.abs(p.duration - 5) < 0.3, `duration ${p.duration}`);
  assert.deepEqual([p.width, p.height], [640, 360]);
  assert.equal(p.audioCodec, 'aac');
  await assert.rejects(() => probeFile(path.join(dir, 'missing.mp4')), /Could not read this file/);
  await writeFile(path.join(dir, 'broken.mp4'), 'this is not a video');
  await assert.rejects(() => probeFile(path.join(dir, 'broken.mp4')), /Could not read this file/);
});

test('cutting a clip from a video file: exact length, with sound', async () => {
  const file = await makeTestVideo(path.join(dir, 'cut.mp4'), { seconds: 8 });
  const dims = await probeFile(file);
  const out = path.join(dir, 'clip.mp4');
  await cutLocal({ quality: 1080 }, file, dims, { start: 2, end: 5 }, out);
  const c = await probeFile(out);
  assert.ok(Math.abs(c.duration - 3) < 0.2, `clip duration ${c.duration}`);
  assert.deepEqual([c.width, c.height], [640, 360]); // smaller than the quality: not enlarged
  assert.equal(c.audioCodec, 'aac');
  assert.deepEqual((await readdir(dir)).filter((f) => f.includes('.tmp')), []); // no half-written file left
});

test('a video works without sound, and a bigger picture is brought down to the chosen quality', async () => {
  const file = await makeTestVideo(path.join(dir, 'big.mp4'), { seconds: 4, width: 1280, height: 720, sound: null });
  const dims = await probeFile(file);
  assert.equal(dims.audioCodec, '');
  const out = path.join(dir, 'small.mp4');
  await cutLocal({ quality: 480 }, file, dims, { start: 0, end: 2 }, out);
  const c = await probeFile(out);
  assert.deepEqual([c.width, c.height], [854, 480]); // 1280×720 brought down to 480 lines
  assert.equal(c.audioCodec, '');
});

test('a cut that cannot be made fails with a clear message and leaves no half-written clip', async () => {
  const file = path.join(dir, 'broken.mp4');
  const out = path.join(dir, 'never.mp4');
  await assert.rejects(() => cutLocal({ quality: 1080 }, file, { width: 640, height: 360 }, { start: 1, end: 3 }, out), /ffmpeg failed/);
  await assert.rejects(() => readdir(out), /ENOENT/);
  assert.deepEqual((await readdir(dir)).filter((f) => f.includes('.tmp')), []);
});

test('one picture of a video as JPEG data; sound the Mac cannot play is converted', async () => {
  const file = await makeTestVideo(path.join(dir, 'frames.mp4'), { seconds: 4, width: 640, height: 360 });
  const jpg = await grabFrame(file, 2, path.join(dir, 'frame.jpg'));
  assert.deepEqual([...jpg.subarray(0, 3)], [0xff, 0xd8, 0xff]); // JPEG signature
  assert.ok(jpg.length > 1000);
  const bytes = await grabFrame(file, 1, path.join(dir, 'f1.jpg'));
  assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.notDeepEqual([...jpg], [...bytes]); // a different moment of the video gives a different picture
  await assert.rejects(() => grabFrame(path.join(dir, 'broken.mp4'), 0, path.join(dir, 'f2.jpg')), /ffmpeg failed/);

  // PCM sound inside an .mkv container, then the "make playable" step: video copied, sound → AAC in MP4
  const { exec } = await import('./helpers.mjs');
  await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'pcm_s16le', path.join(dir, 'odd.mkv')]);
  assert.equal((await probeFile(path.join(dir, 'odd.mkv'))).audioCodec, 'pcm_s16le');
  const work = path.join(dir, 'w');
  await makePlayable(path.join(dir, 'odd.mkv'), work);
  assert.equal((await probeFile(path.join(dir, 'odd.mkv'))).audioCodec, 'aac');
  await makePlayable(path.join(dir, 'frames.mp4'), work); // already playable: untouched
  assert.equal((await probeFile(path.join(dir, 'frames.mp4'))).audioCodec, 'aac');
});

test('a download that cannot work fails with a clear message (nothing to download at this address)', async () => {
  const phases = [];
  const opts = { url: 'https://127.0.0.1:9/nothing-here', cookieArgs: [], work: dir, setPhase: (p) => phases.push(p) };
  await assert.rejects(() => downloadVideo({ ...opts, quality: 720 }), /yt-dlp failed|did not finish/);
  await assert.rejects(() => downloadAudio(opts), /yt-dlp failed|did not finish/);
  await assert.rejects(() => cutSection({ quality: 720, url: opts.url }, { start: 1, end: 3 }, path.join(dir, 'sec.mp4'), dir, 0, []), /yt-dlp failed|did not produce/);
  assert.equal(phases[0], 'downloading video 0%');
  await rename(path.join(dir, 'broken.mp4'), path.join(dir, 'gone.mp4'));
});
