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
const { recoverAfterRestart } = await import('../lib/pipeline.mjs');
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
