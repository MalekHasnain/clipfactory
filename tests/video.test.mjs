// The video tools with the real ffmpeg / ffprobe of this computer, on small test videos made
// for the test. Nothing is downloaded and nothing outside a private temp folder is touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, rename, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeTestVideo, exec } from './helpers.mjs';

const video = await import('../lib/video.mjs');
const {
  probeFile, cutLocal, grabFrame, makePlayable, downloadVideo, downloadAudio, cutSection, pictureFilter, outputSize,
  VIDEO_RE, YOUTUBE_RE, QUALITIES, DEFAULT_QUALITY, LAYOUTS, DEFAULT_LAYOUT, SHORT,
} = video;
let dir;
before(async () => { dir = await mkdtemp(path.join(tmpdir(), 'cf-video-test-')); });
after(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });
const noHalfWritten = async () => assert.deepEqual((await readdir(dir)).filter((f) => f.includes('.tmp')), []);

test('what counts as a video file and as a YouTube link; quality and format choices', () => {
  for (const f of ['a.mp4', 'b.MKV', 'c.mov', 'd.flv', 'e.ts', 'f.webm', 'g.avi', 'h.m4v']) assert.ok(VIDEO_RE.test(f), f);
  for (const f of ['a.txt', 'a.mp3', 'a.zip', 'video.mp4.exe']) assert.ok(!VIDEO_RE.test(f), f);
  for (const u of ['https://www.youtube.com/watch?v=abc', 'https://youtu.be/abc', 'https://youtube.com/live/abc', 'https://m.youtube.com/watch?v=abc']) assert.ok(YOUTUBE_RE.test(u), u);
  for (const u of ['https://example.com/watch?v=abc', 'not a link', 'https://www.youtube.com.evil.com/x']) assert.ok(!YOUTUBE_RE.test(u), u);
  assert.deepEqual([...QUALITIES], [2160, 1440, 1080, 720, 480]);
  assert.equal(DEFAULT_QUALITY, 720); // the owner's choice: 720p is fine
  assert.deepEqual([...LAYOUTS], ['fill', 'blur', 'landscape']);
  assert.equal(DEFAULT_LAYOUT, 'blur'); // the owner's choice 2026-11-25: sharp at any quality; a Short is a vertical video
  assert.deepEqual({ ...SHORT }, { width: 1080, height: 1920 });
  assert.equal(pictureFilter('landscape', { width: 1920, height: 1080 }, 1080), null);
  assert.equal(pictureFilter('landscape', { width: 1920, height: 1080 }, 720), 'scale=-2:720');
  assert.equal(pictureFilter('landscape', { width: 720, height: 1280 }, 1080), null); // a tall video is left alone
  assert.throws(() => pictureFilter('square', { width: 1920, height: 1080 }, 1080), /Unknown clip format "square"/);
  assert.deepEqual(outputSize('fill', { width: 1920, height: 1080 }, 720), SHORT);
  assert.deepEqual(outputSize('blur', { width: 640, height: 360 }, 720), SHORT);
  assert.deepEqual(outputSize('landscape', { width: 1920, height: 1080 }, 720), { width: 1280, height: 720 });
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

test('a Short is vertical: with no format given, a clip comes out as 1080×1920 with sound', async () => {
  const file = await makeTestVideo(path.join(dir, 'short.mp4'), { seconds: 8, width: 1920, height: 1080 });
  const dims = await probeFile(file);
  const out = path.join(dir, 'clip-short.mp4');
  await cutLocal({ quality: 720 }, file, dims, { start: 2, end: 5 }, out); // no layout → the default
  const c = await probeFile(out);
  assert.deepEqual([c.width, c.height], [1080, 1920]);
  assert.ok(Math.abs(c.duration - 3) < 0.2, `clip duration ${c.duration}`);
  assert.equal(c.audioCodec, 'aac');
  await noHalfWritten();
});

test('both vertical styles work from a wide video, with or without sound', async () => {
  const wide = await makeTestVideo(path.join(dir, 'wide.mp4'), { seconds: 6, width: 1280, height: 720 });
  const silent = await makeTestVideo(path.join(dir, 'silent.mp4'), { seconds: 6, width: 640, height: 360, sound: null });
  const dims = await probeFile(wide);
  const sdims = await probeFile(silent);
  for (const layout of ['fill', 'blur']) {
    const out = path.join(dir, `${layout}.mp4`);
    await cutLocal({ quality: 720, layout }, wide, dims, { start: 1, end: 4 }, out);
    const c = await probeFile(out);
    assert.deepEqual([c.width, c.height], [1080, 1920], layout);
    assert.ok(Math.abs(c.duration - 3) < 0.2, `${layout} duration ${c.duration}`);
    assert.equal(c.audioCodec, 'aac', layout);
    const quiet = path.join(dir, `${layout}-silent.mp4`);
    await cutLocal({ quality: 720, layout }, silent, sdims, { start: 0, end: 2 }, quiet);
    const q = await probeFile(quiet);
    assert.deepEqual([q.width, q.height], [1080, 1920], `${layout} silent`);
    assert.equal(q.audioCodec, '', `${layout} silent`);
  }
  await noHalfWritten();
  // the two styles really are different pictures
  await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '2', '-i', path.join(dir, 'fill.mp4'), '-frames:v', '1', '-vf', 'scale=54:96', '-f', 'rawvideo', '-pix_fmt', 'rgb24', path.join(dir, 'fill.rgb')]);
  await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '2', '-i', path.join(dir, 'blur.mp4'), '-frames:v', '1', '-vf', 'scale=54:96', '-f', 'rawvideo', '-pix_fmt', 'rgb24', path.join(dir, 'blur.rgb')]);
  const { readFile } = await import('node:fs/promises');
  assert.equal((await readFile(path.join(dir, 'fill.rgb'))).length, 54 * 96 * 3);
  assert.notDeepEqual(await readFile(path.join(dir, 'fill.rgb')), await readFile(path.join(dir, 'blur.rgb')));
});

test('landscape is still possible: exact length, picture not enlarged, bigger ones brought down to the quality', async () => {
  const file = await makeTestVideo(path.join(dir, 'cut.mp4'), { seconds: 8 });
  const dims = await probeFile(file);
  const out = path.join(dir, 'clip.mp4');
  await cutLocal({ quality: 1080, layout: 'landscape' }, file, dims, { start: 2, end: 5 }, out);
  const c = await probeFile(out);
  assert.ok(Math.abs(c.duration - 3) < 0.2, `clip duration ${c.duration}`);
  assert.deepEqual([c.width, c.height], [640, 360]); // smaller than the quality: not enlarged
  assert.equal(c.audioCodec, 'aac');

  const big = await makeTestVideo(path.join(dir, 'big.mp4'), { seconds: 4, width: 1280, height: 720, sound: null });
  const bdims = await probeFile(big);
  const small = path.join(dir, 'small.mp4');
  await cutLocal({ quality: 480, layout: 'landscape' }, big, bdims, { start: 0, end: 2 }, small);
  assert.deepEqual((await probeFile(small)).width, 854);
  assert.equal((await probeFile(small)).height, 480); // 1280×720 brought down to 480 lines
  assert.equal((await probeFile(small)).audioCodec, '');

  // a portrait (phone) video in this format is brought down by its width — it used to fail on every clip
  const tall = await makeTestVideo(path.join(dir, 'tall.mp4'), { seconds: 3, width: 720, height: 1280 });
  const tdims = await probeFile(tall);
  assert.equal(pictureFilter('landscape', tdims, 480), 'scale=480:-2');
  const narrow = path.join(dir, 'narrow.mp4');
  await cutLocal({ quality: 480, layout: 'landscape' }, tall, tdims, { start: 0, end: 2 }, narrow);
  const n = await probeFile(narrow);
  assert.deepEqual([n.width, n.height], [480, 854]);
  assert.deepEqual(outputSize('landscape', tdims, 480), { width: 480, height: 854 }); // what the app says it will make
  assert.equal(n.audioCodec, 'aac');

  // a phone video stored sideways (1280×720 plus a "turn 90°" note): the app must see the picture that is SHOWN
  const turned = path.join(dir, 'turned.mp4');
  await exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-display_rotation', '90', '-i', big, '-c', 'copy', turned]); // needs ffmpeg 6 or newer
  const rdims = await probeFile(turned);
  assert.deepEqual([rdims.width, rdims.height], [720, 1280]);
  const plain = await probeFile(big);
  assert.deepEqual([plain.width, plain.height], [1280, 720]); // the same picture without a turn note is still wide
  const upright = path.join(dir, 'upright.mp4');
  await cutLocal({ quality: 480, layout: 'landscape' }, turned, rdims, { start: 0, end: 2 }, upright);
  const u = await probeFile(upright);
  assert.deepEqual([u.width, u.height], [480, 854]); // it used to come out 406×720: tiny
  assert.deepEqual([u.width, u.height], [outputSize('landscape', rdims, 480).width, outputSize('landscape', rdims, 480).height]);
  const full = path.join(dir, 'full.mp4');
  await cutLocal({ quality: 720, layout: 'fill' }, turned, rdims, { start: 0, end: 2 }, full);
  const shown = await probeFile(full);
  assert.deepEqual([shown.width, shown.height], [1080, 1920]); // the default Short format, whole and sharp
});

test('a video that is already vertical stays whole in every vertical style', async () => {
  const tall = await makeTestVideo(path.join(dir, 'tall.mp4'), { seconds: 4, width: 720, height: 1280 });
  const dims = await probeFile(tall);
  for (const layout of ['fill', 'blur']) {
    const out = path.join(dir, `tall-${layout}.mp4`);
    await cutLocal({ quality: 720, layout }, tall, dims, { start: 0, end: 2 }, out);
    assert.deepEqual([(await probeFile(out)).width, (await probeFile(out)).height], [1080, 1920], layout);
  }
});

test('a cut that cannot be made fails with a clear message and leaves no half-written clip', async () => {
  const file = path.join(dir, 'broken.mp4');
  const out = path.join(dir, 'never.mp4');
  await assert.rejects(() => cutLocal({ quality: 1080 }, file, { width: 640, height: 360 }, { start: 1, end: 3 }, out), /ffmpeg failed/);
  await assert.rejects(() => cutLocal({ quality: 1080, layout: 'square' }, file, { width: 640, height: 360 }, { start: 1, end: 3 }, out), /Unknown clip format "square"/);
  await assert.rejects(() => readdir(out), /ENOENT/);
  await noHalfWritten();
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
  await assert.rejects(() => downloadVideo({ ...opts, quality: 1440 }), /yt-dlp failed|did not finish/);
  await assert.rejects(() => downloadAudio(opts), /yt-dlp failed|did not finish/);
  await assert.rejects(() => cutSection({ quality: 720, url: opts.url }, { start: 1, end: 3 }, path.join(dir, 'sec.mp4'), dir, 0, []), /yt-dlp failed|did not produce/);
  assert.equal(phases[0], 'downloading video 0%');
  await rename(path.join(dir, 'broken.mp4'), path.join(dir, 'gone.mp4'));
});
