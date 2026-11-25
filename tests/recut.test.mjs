// The script that re-cuts the clips of an existing job into another format. It replaces files,
// so it is tried on private folders only (small real videos made with ffmpeg).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJobFolders, readJson } from '../lib/storage.mjs';
import { probeFile } from '../lib/video.mjs';
import { makeTestVideo } from './helpers.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'recut-job-clips.mjs');
const run = (...args) => execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
let dir;
let source;
let jobDir;
const CLIPS = [
  { file: 'clips/GTA 6 - One.mp4', title: 'GTA 6 - One', altTitles: ['GTA 6 - Alt'], description: 'd', tags: ['gta 6'], hashtags: ['#GTA6'], start: 0, end: 2, seconds: 2, layout: 'landscape', width: 1280, height: 720 },
  { file: 'clips/GTA 6 - Two.mp4', title: 'GTA 6 - Two', altTitles: [], description: 'd', tags: ['gta 6'], hashtags: ['#GTA6'], start: 3, end: 5, seconds: 2, layout: 'landscape', width: 1280, height: 720 },
];
const names = async (sub) => (await readdir(sub.startsWith(path.sep) ? sub : path.join(jobDir, sub))).sort();

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'cf-recut-test-'));
  source = await makeTestVideo(path.join(dir, 'recording.mp4'), { seconds: 6, width: 1280, height: 720 });
  jobDir = path.join(dir, '001 - Test video');
  await createJobFolders(jobDir);
  for (const c of CLIPS) {
    await writeFile(path.join(jobDir, c.file), 'OLD WIDE CLIP');
    await writeFile(path.join(jobDir, 'upload pack', `${path.basename(c.file, '.mp4')}.txt`), 'pack text');
  }
  await writeFile(path.join(jobDir, 'job info', 'job.json'), JSON.stringify({ number: 1, title: 'Test video', source: 'local', url: source, status: 'done', quality: 720, layout: 'landscape', clips: CLIPS, notice: '', keywords: { main: 'GTA 6', focus: [] } }));
  await writeFile(path.join(jobDir, 'job info', 'log.txt'), 'first log line\n');
});
after(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

test('wide clips → vertical "zoomed to fill": the clips are replaced, the old ones archived, the record updated', async () => {
  const out = run(jobDir, '--layout', 'fill');
  assert.match(out, /Format "fill" → 1080×1920 → clips\/ \(replacing the clips there\)/);
  assert.match(out, /Done: 2 clips, all 1080×1920\./);

  assert.deepEqual(await names('clips'), ['GTA 6 - One.mp4', 'GTA 6 - Two.mp4']); // same names = same titles
  const a = await probeFile(path.join(jobDir, 'clips', 'GTA 6 - One.mp4'));
  assert.deepEqual([a.width, a.height], [1080, 1920]);
  assert.ok(Math.abs(a.duration - 2) < 0.2);
  assert.equal(a.audioCodec, 'aac');

  assert.deepEqual(await names('job info/replaced clips'), ['1']);
  assert.deepEqual(await names('job info/replaced clips/1'), ['GTA 6 - One.mp4', 'GTA 6 - Two.mp4', 'README.txt']);
  assert.equal(await readFile(path.join(jobDir, 'job info/replaced clips/1/GTA 6 - One.mp4'), 'utf8'), 'OLD WIDE CLIP'); // the old clips themselves, untouched
  assert.match(await readFile(path.join(jobDir, 'job info/replaced clips/1/README.txt'), 'utf8'), /These 2 clips were replaced on .* by the "fill" version in the clips folder\./);

  const meta = await readJson(path.join(jobDir, 'job info', 'job.json'));
  assert.deepEqual([meta.number, meta.title, meta.status, meta.notice, meta.keywords], [1, 'Test video', 'done', '', { main: 'GTA 6', focus: [] }]); // nothing else in the record was lost
  assert.equal(meta.layout, 'fill');
  assert.deepEqual(meta.clips.map((c) => [c.title, c.file, c.start, c.end, c.layout, c.width, c.height, c.altTitles]), [
    ['GTA 6 - One', 'clips/GTA 6 - One.mp4', 0, 2, 'fill', 1080, 1920, ['GTA 6 - Alt']],
    ['GTA 6 - Two', 'clips/GTA 6 - Two.mp4', 3, 5, 'fill', 1080, 1920, []],
  ]);
  assert.equal(await readFile(path.join(jobDir, 'upload pack/GTA 6 - One.txt'), 'utf8'), 'pack text'); // packs are left alone
  const log = await readFile(path.join(jobDir, 'job info', 'log.txt'), 'utf8');
  assert.match(log, /^first log line\n/m);
  assert.match(log, /the 2 clips were re-cut in the format "fill" \(1080×1920\)/);
  assert.deepEqual(await readdir(jobDir), (await readdir(jobDir)).filter((f) => f !== '.recut-in-progress')); // no staging folder left
});

test('a second format goes to its own sub-folder; "clips/" stays as it is', async () => {
  const out = run(jobDir, '--layout', 'blur', '--into', 'clips - blurred background');
  assert.match(out, /Done: 2 clips, all 1080×1920\./);
  assert.deepEqual(await names('clips - blurred background'), ['GTA 6 - One.mp4', 'GTA 6 - Two.mp4']);
  const blur = await probeFile(path.join(jobDir, 'clips - blurred background', 'GTA 6 - One.mp4'));
  assert.deepEqual([blur.width, blur.height], [1080, 1920]);
  assert.deepEqual(await names('clips'), ['GTA 6 - One.mp4', 'GTA 6 - Two.mp4']);
  assert.equal((await probeFile(path.join(jobDir, 'clips', 'GTA 6 - One.mp4'))).height, 1920); // still the "fill" clips
  assert.deepEqual(await names('job info/replaced clips'), ['1']); // nothing archived this time
  const meta = await readJson(path.join(jobDir, 'job info', 'job.json'));
  assert.equal(meta.layout, 'fill');
  assert.deepEqual(meta.extraLayouts, { blur: { folder: 'clips - blurred background', width: 1080, height: 1920, clips: 2 } });
});

test('back to landscape: replaced again, and the vertical clips are archived as set 2', async () => {
  const out = run(jobDir, '--layout', 'landscape', '--quality', '720');
  assert.match(out, /Done: 2 clips, all 1280×720\./);
  const a = await probeFile(path.join(jobDir, 'clips', 'GTA 6 - One.mp4'));
  assert.deepEqual([a.width, a.height], [1280, 720]);
  assert.deepEqual(await names('job info/replaced clips'), ['1', '2']);
  assert.equal((await probeFile(path.join(jobDir, 'job info/replaced clips/2/GTA 6 - One.mp4'))).height, 1920);
  assert.equal((await readJson(path.join(jobDir, 'job info', 'job.json'))).layout, 'landscape');
});

test('nothing to cut from, wrong format or wrong folder → clear message, nothing changed', async () => {
  const noVideo = path.join(dir, '002 - No saved video');
  await createJobFolders(noVideo);
  await writeFile(path.join(noVideo, 'job info', 'job.json'), JSON.stringify({ number: 2, title: 'v', source: 'youtube', url: 'https://youtu.be/abc', clips: CLIPS }));
  assert.throws(() => run(noVideo, '--layout', 'fill'), /Cannot find a video to cut from.*Nothing was changed\./);
  assert.deepEqual(await readdir(path.join(noVideo, 'clips')), []);
  assert.throws(() => run(jobDir, '--layout', 'square'), /Usage: node scripts\/recut-job-clips\.mjs/);
  assert.throws(() => run(), /Usage: node scripts\/recut-job-clips\.mjs/);
  assert.throws(() => run(path.join(dir, 'no-such-job'), '--layout', 'fill'), /Usage: node scripts\/recut-job-clips\.mjs/);
  // a job without a saved download can still be re-cut when a video is given by hand
  assert.match(run(noVideo, '--layout', 'fill', '--source', source), /Done: 2 clips, all 1080×1920\./);
  assert.deepEqual(await readdir(path.join(noVideo, 'clips')), ['GTA 6 - One.mp4', 'GTA 6 - Two.mp4']); // made from the video given by hand
  const given = await readJson(path.join(noVideo, 'job info', 'job.json'));
  assert.equal(given.download.file, path.relative(noVideo, source)); // the job now remembers which video to reuse
});

test('a folder name that would overwrite something is refused before anything is touched', async () => {
  const before = (await readdir(jobDir)).sort();
  const blurred = (await probeFile(path.join(jobDir, 'clips - blurred background', 'GTA 6 - One.mp4'))).height;
  for (const into of ['clips', ' Clips ', 'CLIPS', 'job info', 'job info/replaced clips/1', '../001 - Test video/clips', 'uploads\\x', '..', '.recut-in-progress', 'upload pack', 'downloads', 'transcripts']) {
    assert.throws(() => run(jobDir, '--layout', 'blur', '--into', into), /--into must be a plain new sub-folder name.*Nothing was changed\./, JSON.stringify(into));
  }
  // the folder that already holds another version of these clips is not reused for a third one
  assert.throws(() => run(jobDir, '--layout', 'landscape', '--into', 'Clips - Blurred Background'), /already holds the "blur" version of these clips.*Nothing was changed\./);
  assert.deepEqual((await readdir(jobDir)).sort(), before); // no folder was made, nothing moved
  assert.equal((await probeFile(path.join(jobDir, 'clips - blurred background', 'GTA 6 - One.mp4'))).height, blurred); // the blurred clips are still the blurred clips
  assert.deepEqual(await names('clips'), ['GTA 6 - One.mp4', 'GTA 6 - Two.mp4']); // and the real clips are untouched
  // re-cutting into the same folder with the same format is fine (it replaces that format's own earlier files)
  assert.match(run(jobDir, '--layout', 'blur', '--into', 'clips - blurred background'), /Done: 2 clips, all 1080×1920\./);
});
