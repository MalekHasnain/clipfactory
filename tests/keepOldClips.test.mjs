// The script that keeps the clips of an old-layout job inside the new job folder that replaces
// it. It moves and deletes files, so it is tried on private folders only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJobFolders, readJson } from '../lib/storage.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'keep-old-clips.mjs');
const run = (...args) => execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
let dir;

before(async () => { dir = await mkdtemp(path.join(tmpdir(), 'cf-keep-test-')); });
after(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

test('every clip of the old job moves into "job info/first run clips", with a note and a record', async () => {
  const old = path.join(dir, 'old', '20261124212819-gta-6-all-15-endings');
  await mkdir(old, { recursive: true });
  for (const f of ['01-the-jump.mp4', '02-the-discovery.mp4', 'notes.txt']) await writeFile(path.join(old, f), f);
  const jobDir = path.join(dir, 'jobs', '001 - GTA 6 - ALL ENDINGS');
  await createJobFolders(jobDir);
  await writeFile(path.join(jobDir, 'job info', 'job.json'), JSON.stringify({ number: 1, title: 'GTA 6 - ALL ENDINGS', status: 'done', clips: [{ file: 'clips/GTA 6 Endings - One.mp4' }] }));
  await writeFile(path.join(jobDir, 'job info', 'log.txt'), 'earlier log line\n');

  const out = run(old, jobDir);

  assert.match(out, /Moved 2 clips into/);
  const kept = path.join(jobDir, 'job info', 'first run clips');
  assert.deepEqual((await readdir(kept)).sort(), ['01-the-jump.mp4', '02-the-discovery.mp4', 'README.txt']);
  assert.match(await readFile(path.join(kept, '01-the-jump.mp4'), 'utf8'), /01-the-jump/); // the file itself, not a copy that lost its content
  assert.match(await readFile(path.join(kept, 'README.txt'), 'utf8'), /These 2 clips come from the first run/);
  assert.match(await readFile(path.join(kept, 'README.txt'), 'utf8'), /nothing is lost/);
  const meta = await readJson(path.join(jobDir, 'job info', 'job.json'));
  assert.equal(meta.number, 1); // everything that was in the record is still there
  assert.equal(meta.clips.length, 1);
  assert.deepEqual(meta.firstRun.clips, ['job info/first run clips/01-the-jump.mp4', 'job info/first run clips/02-the-discovery.mp4']);
  assert.equal(meta.firstRun.movedFrom, old);
  const log = await readFile(path.join(jobDir, 'job info', 'log.txt'), 'utf8');
  assert.match(log, /^earlier log line\n/m);
  assert.match(log, /the 2 clips of the first run \(old layout\) were moved into "job info\/first run clips"/);
  // the other old files are kept; only the now-empty old folder disappears
  assert.deepEqual(await readdir(path.join(dir, 'old')), ['20261124212819-gta-6-all-15-endings']);
  assert.deepEqual(await readdir(old), ['notes.txt']);
});

test('an old folder that becomes empty is removed; running it twice changes nothing', async () => {
  const old = path.join(dir, 'old2', 'x');
  await mkdir(old, { recursive: true });
  await writeFile(path.join(old, 'only.mp4'), 'clip');
  const jobDir = path.join(dir, 'jobs', '002 - Another video');
  await createJobFolders(jobDir);
  await writeFile(path.join(jobDir, 'job info', 'job.json'), JSON.stringify({ number: 2, title: 'Another video', status: 'done' }));
  assert.match(run(old, jobDir), /Moved 1 clip into/);
  await assert.rejects(() => readdir(old), /ENOENT/); // the now-empty old folder itself is removed
  assert.deepEqual(await readdir(path.dirname(old)), []); // …and only that folder: its parent stays
  assert.match(await readFile(path.join(jobDir, 'job info', 'first run clips', 'README.txt'), 'utf8'), /This 1 clip comes from the first run/);
  assert.match(run(old, jobDir), /already kept here\. Nothing to do\./); // second run: no error, no change
  assert.deepEqual((await readdir(path.join(jobDir, 'job info', 'first run clips'))).sort(), ['README.txt', 'only.mp4']);
});

test('wrong arguments → usage message, nothing touched', async () => {
  const jobDir = path.join(dir, 'jobs', '003 - Third');
  await createJobFolders(jobDir);
  assert.throws(() => run(), /Usage: node scripts\/keep-old-clips\.mjs/);
  assert.throws(() => run(path.join(dir, 'does-not-exist'), jobDir), /Usage: node scripts\/keep-old-clips\.mjs/);
  assert.throws(() => run(dir, path.join(dir, 'no-such-job')), /Usage: node scripts\/keep-old-clips\.mjs/);
  assert.deepEqual((await readdir(path.join(jobDir, 'job info'))), []); // nothing was created in the job
});
