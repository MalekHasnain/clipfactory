import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// What happens when the app starts after it was closed in the middle of a job.
//
// Rule for this test: NO app file is imported on top. App files read their settings the moment
// they load, so every path is redirected to a private place first, then the files are loaded,
// and it is PROVEN that they point at the private place before anything is called.
const dir = await mkdtemp(path.join(tmpdir(), 'cf-recover-test-'));
const dataDir = path.join(dir, 'jobs');
const workDir = path.join(dir, 'work');
process.env.CLIPFACTORY_DATA_DIR = dataDir;
process.env.CLIPFACTORY_WORK_DIR = workDir;
process.env.CLIPFACTORY_CACHE_DIR = path.join(dir, 'cache');
const config = await import('../lib/config.mjs');
const storage = await import('../lib/storage.mjs');
const { createJobFolders, writeJson, readJson, listJobs } = storage;
const { recoverAfterRestart } = await import('../lib/jobEnd.mjs');
after(() => rm(dir, { recursive: true, force: true }));

const privatePaths = () => {
  assert.equal(config.DATA_DIR, dataDir, 'jobs folder must be the private test folder');
  assert.equal(config.WORK_DIR, workDir, 'temp folder must be the private test folder');
  assert.ok(dataDir.startsWith(tmpdir()) && workDir.startsWith(tmpdir()));
};
const job = async (name, meta) => {
  const p = path.join(dataDir, name);
  await createJobFolders(p);
  await writeJson(path.join(p, 'job info', 'job.json'), { title: name.slice(6), ...meta });
  return p;
};

test('the app files loaded here point at the private test folders, never at the real ones', () => {
  privatePaths();
});

test('an interrupted empty job is removed; one that holds a download is kept and marked', async () => {
  privatePaths();
  const empty = await job('001 - Interrupted empty', { status: 'running' });
  const withVideo = await job('002 - Interrupted with video', { status: 'running' });
  await writeFile(path.join(withVideo, 'downloads', 'video.mp4'), 'x');
  const done = await job('003 - Finished job', { status: 'done' });
  await writeFile(path.join(done, 'clips', 'GTA 6 One.mp4'), 'x');
  await mkdir(path.join(workDir, '20261125040332'), { recursive: true });
  await writeFile(path.join(workDir, '20261125040332', 'full.mp4.part'), 'small leftover');
  const big = path.join(workDir, '20261125040333');
  await mkdir(big, { recursive: true });
  await writeFile(path.join(big, 'full.mp4.part'), Buffer.alloc(201 * 1048576));

  await recoverAfterRestart();

  await assert.rejects(() => readdir(empty), /ENOENT/); // nothing worth keeping: gone
  const kept = (await listJobs(dataDir)).find((j) => j.number === 2);
  assert.equal(kept.status, 'error');
  assert.match((await readJson(path.join(withVideo, 'job info', 'job.json'))).error, /closed before this job finished/);
  assert.match(await readFile(path.join(withVideo, 'job info', 'log.txt'), 'utf8'), /closed before this job finished/);
  assert.equal((await listJobs(dataDir)).find((j) => j.number === 3).clips, 1); // finished jobs are not touched
  await assert.rejects(() => readdir(path.join(workDir, '20261125040332')), /ENOENT/); // small temp leftover removed
  assert.ok((await readdir(workDir)).includes('20261125040333')); // a big unfinished download is kept
  await recoverAfterRestart(); // running it again changes nothing and never throws
  assert.deepEqual((await listJobs(dataDir)).map((j) => j.number), [2, 3]);
  assert.deepEqual((await readdir(dataDir)).sort(), ['002 - Interrupted with video', '003 - Finished job']);
});

test('a finished download is written into the record of an interrupted job, so the next run reuses it', async () => {
  privatePaths();
  const { findJobWithDownload } = storage;
  // the app was closed after the download but (in an old version) before the record knew about it
  const p = await job('004 - Interrupted after download', { status: 'running', videoId: 'abc' });
  await writeFile(path.join(p, 'downloads', 'GTA 6 - ALL ENDINGS.mp4'), 'x');
  assert.equal(await findJobWithDownload('abc', dataDir), null);
  await recoverAfterRestart();
  const meta = await readJson(path.join(p, 'job info', 'job.json'));
  assert.equal(meta.status, 'error');
  assert.equal(meta.download.file, path.join('downloads', 'GTA 6 - ALL ENDINGS.mp4'));
  assert.match(meta.error, /the saved video is reused/);
  assert.equal((await findJobWithDownload('abc', dataDir)).job.number, 4);
});

test('a half-written clip is no clip: it is removed and never counts as a reason to keep a job', async () => {
  privatePaths();
  const onlyTmp = await job('005 - Interrupted while cutting', { status: 'running' });
  await writeFile(path.join(onlyTmp, 'clips', 'Half done.mp4.tmp.mp4'), 'half');
  const real = await job('006 - Interrupted with a real clip', { status: 'running' });
  await writeFile(path.join(real, 'clips', 'GTA 6 One.mp4'), 'x');
  await writeFile(path.join(real, 'clips', 'Half done.mp4.tmp.mp4'), 'half');
  const finished = await job('007 - Finished job', { status: 'done' });
  await writeFile(path.join(finished, 'clips', 'GTA 6 Two.mp4'), 'x');
  await writeFile(path.join(finished, 'clips', 'Left over.mp4.tmp.mp4'), 'half');
  assert.equal((await listJobs(dataDir)).find((j) => j.number === 7).clips, 1); // not counted before recovery either

  await recoverAfterRestart();

  await assert.rejects(() => readdir(onlyTmp), /ENOENT/); // nothing real inside: removed
  assert.deepEqual((await readdir(path.join(real, 'clips'))), ['GTA 6 One.mp4']);
  assert.match((await readJson(path.join(real, 'job info', 'job.json'))).error, /Start it again to finish it\./); // no download to reuse here
  assert.deepEqual((await readdir(path.join(finished, 'clips'))), ['GTA 6 Two.mp4']);
});

test('big unfinished downloads in the temp folder go after two weeks; recent ones stay', async () => {
  privatePaths();
  const day = 24 * 3600 * 1000;
  const fresh = path.join(workDir, '20261101000001');
  const old = path.join(workDir, '20261101000002');
  for (const d of [fresh, old]) {
    await mkdir(d, { recursive: true });
    await writeFile(path.join(d, 'full.mp4.part'), Buffer.alloc(201 * 1048576));
  }
  const base = Date.now();
  await recoverAfterRestart({ now: base + 10 * day });
  const kept = await readdir(workDir);
  assert.ok(kept.includes(path.basename(fresh)) && kept.includes(path.basename(old))); // ten days old: big leftovers stay
  await recoverAfterRestart({ now: base + 15 * day });
  assert.deepEqual(await readdir(workDir), []); // fifteen days old: gone (also the one from the earlier test)
});
