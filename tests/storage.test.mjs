import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  safeName, jobFolderName, padNumber, nextJobNumber, createJobFolders, readJson, writeJson, writeText, appendText,
  listJobs, findJobWithDownload, SUBFOLDERS, JOB_DIR_RE,
} from '../lib/storage.mjs';

const tmp = () => mkdtemp(path.join(tmpdir(), 'cf-storage-test-'));
const cleanup = async (dir) => rm(dir, { recursive: true, force: true });

test('folder-safe names: forbidden characters are swapped, never too long, never empty or hidden', () => {
  assert.equal(safeName('A/B\\C:D*E?F"G<H>I|J'), 'A B C D E F G H I J');
  assert.equal(safeName('  clip...  '), 'clip');
  assert.equal(safeName('???'), 'video');
  assert.equal(safeName(''), 'video');
  assert.equal(safeName(undefined), 'video');
  const long = safeName(Array.from({ length: 60 }, (_, i) => `word${i}`).join(' '));
  assert.ok(Array.from(long).length <= 80);
  assert.match(long, /^(word\d+ )+word\d+$/); // cut between words, never inside one
  assert.equal(safeName('GTA 6 - ALL 15 ENDINGS (True, Good, Bad) | Grand Theft Auto VI 100%'), 'GTA 6 - ALL 15 ENDINGS (True, Good, Bad) Grand Theft Auto VI 100%');
  assert.ok(Buffer.byteLength(safeName('🎬'.repeat(100))) <= 220);
  assert.equal(safeName(`x${'\u0000\u0001'}y`), 'x y');
  assert.equal(safeName('video\u200bname'), 'videoname');
});

test('job folder names carry the number and the video title', () => {
  assert.equal(padNumber(1), '001');
  assert.equal(padNumber(1234), '1234');
  assert.equal(jobFolderName(7, 'GTA 6: ALL ENDINGS?'), '007 - GTA 6 ALL ENDINGS');
  // the folder carries the whole video title (YouTube titles are at most 100 characters)
  const full = 'GTA 6 - ALL 15 ENDINGS (True, Good, Bad, Psycho, Couple, Single) | Grand Theft Auto VI 100%';
  assert.equal(jobFolderName(1, full), '001 - GTA 6 - ALL 15 ENDINGS (True, Good, Bad, Psycho, Couple, Single) Grand Theft Auto VI 100%');
  const longest = Array.from({ length: 100 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');
  assert.ok(Array.from(jobFolderName(2, longest)).length <= 120 + 6);
  assert.ok(Buffer.byteLength(jobFolderName(3, '🎬'.repeat(100)), 'utf8') <= 255); // never longer than a folder name may be
  assert.ok(JOB_DIR_RE.test('001 - GTA 6 ALL ENDINGS'));
  assert.ok(!JOB_DIR_RE.test('GTA 6 ALL ENDINGS'));
  assert.ok(!JOB_DIR_RE.test('1 - GTA 6'));
});

test('the next job number is one above the highest existing job folder', async () => {
  const dir = await tmp();
  try {
    assert.equal(await nextJobNumber(dir), 1); // no jobs yet
    await mkdir(path.join(dir, '003 - Third video'), { recursive: true });
    await mkdir(path.join(dir, '001 - First video'), { recursive: true });
    await mkdir(path.join(dir, 'not a job'), { recursive: true });
    await writeFile(path.join(dir, '999 - notes.txt'), 'x');
    assert.equal(await nextJobNumber(dir), 4);
  } finally { await cleanup(dir); }
});

test('a job folder gets all its sub-folders', async () => {
  const dir = await tmp();
  try {
    await createJobFolders(path.join(dir, '001 - Test'));
    assert.deepEqual((await readdir(path.join(dir, '001 - Test'))).sort(), [...SUBFOLDERS].sort());
    assert.deepEqual([...SUBFOLDERS], ['clips', 'upload pack', 'transcripts', 'downloads', 'job info']);
    await createJobFolders(path.join(dir, '001 - Test')); // running twice is harmless
  } finally { await cleanup(dir); }
});

test('json and text files are written safely and read back', async () => {
  const dir = await tmp();
  try {
    const file = path.join(dir, 'a', 'b', 'job.json');
    assert.equal(await readJson(file), null);
    await writeJson(file, { number: 1, title: 'GTA 6' });
    assert.deepEqual(await readJson(file), { number: 1, title: 'GTA 6' });
    assert.deepEqual(await readdir(path.join(dir, 'a', 'b')), ['job.json']); // no temporary file left behind
    await writeFile(file, '{broken');
    assert.equal(await readJson(file), null);
    const log = path.join(dir, 'log.txt');
    await writeText(log, 'one');
    await appendText(log, '\ntwo');
    assert.equal(await readFile(log, 'utf8'), 'one\ntwo');
  } finally { await cleanup(dir); }
});

test('the jobs list shows every job folder, lowest number first, with its clip count', async () => {
  const dir = await tmp();
  try {
    await createJobFolders(path.join(dir, '002 - Second video'));
    await createJobFolders(path.join(dir, '001 - GTA 6 - ALL ENDINGS'));
    await writeJson(path.join(dir, '001 - GTA 6 - ALL ENDINGS', 'job info', 'job.json'), { title: 'GTA 6 - ALL ENDINGS (full)', status: 'done', created: '2026-11-25T02:28:19Z', videoId: 'abc', duration: 4361 });
    for (const f of ['GTA 6 One.mp4', 'GTA 6 Two.mp4', 'notes.txt']) await writeText(path.join(dir, '001 - GTA 6 - ALL ENDINGS', 'clips', f), 'x');
    await mkdir(path.join(dir, 'random folder'));
    const jobs = await listJobs(dir);
    assert.deepEqual(jobs.map((j) => [j.number, j.title, j.clips, j.status]), [[1, 'GTA 6 - ALL ENDINGS (full)', 2, 'done'], [2, 'Second video', 0, 'done']]);
    assert.equal(jobs[0].videoId, 'abc');
    assert.equal(jobs[0].hasDownload, false);
    assert.deepEqual(await listJobs(path.join(dir, 'does-not-exist')), []);
  } finally { await cleanup(dir); }
});

test('an earlier job that already saved the video is found by its YouTube id', async () => {
  const dir = await tmp();
  try {
    const one = path.join(dir, '001 - GTA 6 - ALL ENDINGS');
    await createJobFolders(one);
    await writeJson(path.join(one, 'job info', 'job.json'), { videoId: 'abc', download: { file: path.join('downloads', 'GTA 6 - ALL ENDINGS.mp4') } });
    assert.equal(await findJobWithDownload('abc', dir), null); // the record says there is a video, but the file is missing
    await writeText(path.join(one, 'downloads', 'GTA 6 - ALL ENDINGS.mp4'), 'x');
    const again = await findJobWithDownload('abc', dir);
    assert.equal(again.job.number, 1);
    assert.equal(again.file, path.join(one, 'downloads', 'GTA 6 - ALL ENDINGS.mp4'));
    assert.equal(await findJobWithDownload('other', dir), null);
    assert.equal(await findJobWithDownload('', dir), null);
    // a copy is reused only when the caller accepts it (a 720p copy must not serve a 1080p request)
    assert.equal(await findJobWithDownload('abc', dir, async () => false), null);
    assert.equal((await findJobWithDownload('abc', dir, async (file) => (await readFile(file, 'utf8')) === 'x')).job.number, 1);
  } finally { await cleanup(dir); }
});

test('a copy that is not good enough is skipped and the next job\'s copy is tried; the jobs list shows the date from the record', async () => {
  const dir = await tmp();
  try {
    for (const [n, content] of [[1, 'LOW COPY'], [2, 'TALL COPY']]) {
      const job = path.join(dir, `00${n} - Video`);
      await createJobFolders(job);
      await writeText(path.join(job, 'downloads', 'v.mp4'), content);
      await writeJson(path.join(job, 'job info', 'job.json'), { number: n, title: 'Video', source: 'youtube', videoId: 'abc', status: 'done', started: '2026-11-25T05:45:06.258Z', download: { file: 'downloads/v.mp4' } });
    }
    assert.equal((await findJobWithDownload('abc', dir)).job.number, 1); // the first job that has the video
    const tall = await findJobWithDownload('abc', dir, async (file) => (await readFile(file, 'utf8')) === 'TALL COPY');
    assert.deepEqual([tall.job.number, tall.meta.number, await readFile(tall.file, 'utf8')], [2, 2, 'TALL COPY']);
    assert.deepEqual((await listJobs(dir)).map((j) => [j.number, j.created, j.hasDownload]), [[1, '2026-11-25T05:45:06.258Z', true], [2, '2026-11-25T05:45:06.258Z', true]]);
  } finally { await cleanup(dir); }
});
