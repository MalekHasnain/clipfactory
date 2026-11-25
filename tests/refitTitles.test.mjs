// The script that brings an existing job's clips in line with the current title rules.
// It renames files, so it is tried on private folders only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJobFolders, readJson } from '../lib/storage.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'refit-job-titles.mjs');
const run = (...args) => execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
let dir;
const LOG_LINE = '04:16:25  Main keyword: "GTA 6 endings" — also: gta 6 all endings, gta 6 true ending, gta 6 bad ending.\n';

before(async () => { dir = await mkdtemp(path.join(tmpdir(), 'cf-refit-test-')); });
after(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

const OLD_CLIPS = [
  { file: 'clips/GTA 6 Endings Single Parent Promise.mp4', title: 'GTA 6 Endings: Single Parent Promise', altTitles: ['Heartbreak Or Hope?', 'GTA 6 Endings: Tearful Goodbye', 'Heartbreak Or Hope?'], description: 'They talk.', tags: ['gta 6 single ending', 'gta 6 endings'], hashtags: ['#GTA6Endings', '#Gta6AllEndings'], start: 1917, end: 1947, seconds: 30, said: 'you, Jay.', visual: null, reason: 'breakup scene' },
  { file: 'clips/GTA 6 Endings True Couple Pardon Scene.mp4', title: 'GTA 6 Endings True Couple Pardon Scene', altTitles: ['GTA 6 Endings: Pardon Talk'], description: 'They talk.', tags: ['gta 6 pardon'], hashtags: ['#GTA6Endings'], start: 5, end: 32, seconds: 27, said: 'Once we get this pardon.', visual: null, reason: 'opening' },
];

test('titles get the one shape, files and packs follow, the combined files and the record are rewritten', async () => {
  const jobDir = path.join(dir, '001 - GTA 6 - ALL ENDINGS');
  await createJobFolders(jobDir);
  for (const c of OLD_CLIPS) {
    await writeFile(path.join(jobDir, c.file), `VIDEO ${c.title}`);
    await writeFile(path.join(jobDir, 'upload pack', `${path.basename(c.file, '.mp4')}.txt`), 'old pack');
  }
  await writeFile(path.join(jobDir, 'upload pack', 'ALL CLIPS.txt'), 'old all');
  await writeFile(path.join(jobDir, 'upload pack', 'upload pack.csv'), 'old csv');
  await writeFile(path.join(jobDir, 'job info', 'job.json'), JSON.stringify({ number: 1, title: 'GTA 6 - ALL 15 ENDINGS', status: 'done', clipsRequested: 40, clips: OLD_CLIPS, firstRun: { clips: ['a', 'b'] } }));
  await writeFile(path.join(jobDir, 'job info', 'log.txt'), `04:16:23  NOTE: something\n${LOG_LINE}`);

  const out = run(jobDir);

  assert.match(out, /Done: 2 of 2 clips renamed; keyword "GTA 6 endings"\./);
  const clips = (await readdir(path.join(jobDir, 'clips'))).sort();
  assert.deepEqual(clips, ['GTA 6 Endings - Single Parent Promise.mp4', 'GTA 6 Endings - True Couple Pardon Scene.mp4']);
  assert.equal(await readFile(path.join(jobDir, 'clips', clips[0]), 'utf8'), 'VIDEO GTA 6 Endings: Single Parent Promise'); // the clip itself was moved, not recreated
  const packs = (await readdir(path.join(jobDir, 'upload pack'))).sort();
  assert.deepEqual(packs, ['ALL CLIPS.txt', 'GTA 6 Endings - Single Parent Promise.txt', 'GTA 6 Endings - True Couple Pardon Scene.txt', 'upload pack.csv']);
  const pack = await readFile(path.join(jobDir, 'upload pack', 'GTA 6 Endings - Single Parent Promise.txt'), 'utf8');
  assert.match(pack, /^TITLE[^\n]*\nGTA 6 Endings - Single Parent Promise\n/);
  assert.match(pack, /1\. GTA 6 Endings Heartbreak Or Hope\?\n2\. GTA 6 Endings: Tearful Goodbye\n/); // doubles gone, keyword added, no empty line where the double was
  assert.match(pack, /#GTA6Endings #GTA6AllEndings #GTA6TrueEnding/); // acronyms spelled right, taken from the keywords
  assert.match(pack, /gta 6 endings, gta 6 single ending/); // the main keyword is first among the tags
  assert.match(pack, /Why the AI picked this moment: breakup scene/);
  assert.match(await readFile(path.join(jobDir, 'upload pack', 'ALL CLIPS.txt'), 'utf8'), /2 clips from: GTA 6 - ALL 15 ENDINGS/);
  assert.match(await readFile(path.join(jobDir, 'upload pack', 'upload pack.csv'), 'utf8'), /"GTA 6 Endings - Single Parent Promise.mp4","GTA 6 Endings - Single Parent Promise"/);
  const meta = await readJson(path.join(jobDir, 'job info', 'job.json'));
  assert.equal(meta.number, 1);
  assert.equal(meta.clipsRequested, 40);
  assert.deepEqual(meta.firstRun, { clips: ['a', 'b'] }); // nothing else in the record was lost
  assert.deepEqual(meta.keywords, { main: 'GTA 6 endings', focus: ['gta 6 all endings', 'gta 6 true ending', 'gta 6 bad ending'] });
  assert.equal(meta.clips[0].title, 'GTA 6 Endings - Single Parent Promise');
  assert.equal(meta.clips[0].file, 'clips/GTA 6 Endings - Single Parent Promise.mp4');
  assert.equal(meta.clips[0].start, 1917);
  assert.match(await readFile(path.join(jobDir, 'job info', 'log.txt'), 'utf8'), /titles brought in line with the current title rules \(2 of 2 clips renamed\)/);

  // running it again changes nothing
  const again = run(jobDir);
  assert.match(again, /Done: 0 of 2 clips renamed/);
  assert.deepEqual((await readdir(path.join(jobDir, 'clips'))).sort(), clips);
});

test('a record with its keywords needs no log line; a missing clip file stops before changing anything', async () => {
  const jobDir = path.join(dir, '002 - With keywords');
  await createJobFolders(jobDir);
  const clip = { file: 'clings/no.mp4', title: 'Every Ending Ranked In GTA 6', altTitles: [], description: 'd', tags: [], hashtags: [], start: 1, end: 2 };
  await writeFile(path.join(jobDir, 'job info', 'job.json'), JSON.stringify({ number: 2, title: 'v', clips: [{ ...clip, file: 'clips/GTA 6 Every Ending Ranked In.mp4' }], keywords: { main: 'GTA 6', focus: [] } }));
  await writeFile(path.join(jobDir, 'clips', 'GTA 6 Every Ending Ranked In.mp4'), 'x');
  assert.match(run(jobDir), /GTA 6 - Every Ending Ranked\n/); // keyword moved to the front, the dangling "In" dropped

  const broken = path.join(dir, '003 - Broken');
  await createJobFolders(broken);
  await writeFile(path.join(broken, 'job info', 'job.json'), JSON.stringify({ number: 3, title: 'v', clips: [{ ...clip, file: 'clips/GTA 6 Old.mp4', title: 'GTA 6 Old Title' }], keywords: { main: 'GTA 6', focus: [] } }));
  assert.throws(() => run(broken), /Missing clip file: clips\/GTA 6 Old\.mp4 — stopped/);
});

test('a missing clip anywhere in the list stops before the first rename — no job is left half changed', async () => {
  const jobDir = path.join(dir, '005 - Second clip missing');
  await createJobFolders(jobDir);
  const clips = ['GTA 6 Endings First One Here', 'GTA 6 Endings Second One Here', 'GTA 6 Endings Third One Here'].map((title, i) => ({ file: `clips/${title}.mp4`, title, altTitles: [], description: 'd', tags: [], hashtags: [], start: i * 30, end: i * 30 + 20 }));
  for (const c of [clips[0], clips[2]]) {
    await writeFile(path.join(jobDir, c.file), `VIDEO ${c.title}`);
    await writeFile(path.join(jobDir, 'upload pack', `${c.title}.txt`), 'old pack');
  }
  await writeFile(path.join(jobDir, 'upload pack', 'ALL CLIPS.txt'), 'old all');
  await writeFile(path.join(jobDir, 'job info', 'job.json'), JSON.stringify({ number: 5, title: 'v', clips, keywords: { main: 'GTA 6 endings', focus: [] } }));
  assert.throws(() => run(jobDir), /Missing clip file: clips\/GTA 6 Endings Second One Here\.mp4 — stopped\. Nothing was changed\./);
  assert.deepEqual((await readdir(path.join(jobDir, 'clips'))).sort(), ['GTA 6 Endings First One Here.mp4', 'GTA 6 Endings Third One Here.mp4']); // the clip before the missing one was NOT renamed
  assert.deepEqual((await readdir(path.join(jobDir, 'upload pack'))).sort(), ['ALL CLIPS.txt', 'GTA 6 Endings First One Here.txt', 'GTA 6 Endings Third One Here.txt']);
  assert.equal(await readFile(path.join(jobDir, 'upload pack', 'ALL CLIPS.txt'), 'utf8'), 'old all');
  assert.deepEqual((await readdir(path.join(jobDir, 'job info'))).sort(), ['job.json']); // nothing archived, no log written
  assert.deepEqual(JSON.parse(await readFile(path.join(jobDir, 'job info', 'job.json'), 'utf8')).clips, clips);
});

test('a title with ? or " becomes exactly the file name; the old text packs are kept, not deleted', async () => {
  const jobDir = path.join(dir, '006 - Signs in the title');
  await createJobFolders(jobDir);
  const clips = [{ file: 'clips/GTA 6 Endings Did He Really Do That.mp4', title: 'GTA 6 Endings: Did He Really Do That?', altTitles: [], description: 'd', tags: [], hashtags: [], start: 1, end: 2 }];
  await writeFile(path.join(jobDir, clips[0].file), 'VIDEO');
  await writeFile(path.join(jobDir, 'upload pack', 'GTA 6 Endings Did He Really Do That.txt'), 'old pack');
  await writeFile(path.join(jobDir, 'job info', 'job.json'), JSON.stringify({ number: 6, title: 'v', clips, keywords: { main: 'GTA 6 endings', focus: [] } }));
  assert.match(run(jobDir), /GTA 6 Endings - Did He Really Do That\n/);
  assert.deepEqual(await readdir(path.join(jobDir, 'clips')), ['GTA 6 Endings - Did He Really Do That.mp4']);
  assert.deepEqual((await readdir(path.join(jobDir, 'upload pack'))).sort(), ['ALL CLIPS.txt', 'GTA 6 Endings - Did He Really Do That.txt', 'upload pack.csv']);
  assert.equal(await readFile(path.join(jobDir, 'job info', 'old titles', '1', 'GTA 6 Endings Did He Really Do That.txt'), 'utf8'), 'old pack'); // kept, not deleted
  const meta = JSON.parse(await readFile(path.join(jobDir, 'job info', 'job.json'), 'utf8'));
  assert.deepEqual([meta.clips[0].title, meta.clips[0].file], ['GTA 6 Endings - Did He Really Do That', 'clips/GTA 6 Endings - Did He Really Do That.mp4']);
});

test('wrong arguments or no keyword found → clear message, nothing touched', async () => {
  const jobDir = path.join(dir, '004 - No keyword');
  await createJobFolders(jobDir);
  assert.throws(() => run(), /Usage: node scripts\/refit-job-titles\.mjs/);
  assert.throws(() => run(path.join(dir, 'no-such-job')), /Usage: node scripts\/refit-job-titles\.mjs/);
  await writeFile(path.join(jobDir, 'job info', 'job.json'), JSON.stringify({ number: 4, title: 'v', clips: [] }));
  assert.match(run(jobDir), /This job has no clips\. Nothing to do\./);
  await writeFile(path.join(jobDir, 'job info', 'job.json'), JSON.stringify({ number: 4, title: 'v', clips: [{ file: 'clips/a.mp4', title: 'A title for a clip', altTitles: [], tags: [] }] }));
  await writeFile(path.join(jobDir, 'clips', 'a.mp4'), 'x');
  assert.throws(() => run(jobDir), /Cannot find which keyword this job was made with/);
  assert.deepEqual((await readdir(path.join(jobDir, 'clips'))), ['a.mp4']);
  assert.deepEqual((await readdir(path.join(jobDir, 'upload pack'))), []);
});
