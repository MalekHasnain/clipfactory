// The script that asks the AI again for the titles of an existing job's clips. It renames files,
// so it is tried on a private folder only, with a stand-in AI service on this computer — the
// real AI service, the real keys and the real jobs folder are never touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm, readdir, readFile, mkdir, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJobFolders, readJson, writeJson } from '../lib/storage.mjs';
import { packText } from '../lib/packs.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'retitle-job.mjs');
const KEY = 'dummy-zai-key-for-the-retitle-test';
let server;
let dir;
let env;
let mode = 'good'; // what the stand-in AI answers the next question with
const seen = [];
const clipOf = (n, extra = {}) => ({
  file: '', title: '', altTitles: [], description: 'old description text', tags: ['gta 6'], hashtags: ['#GTA6'],
  start: (n - 1) * 30, end: (n - 1) * 30 + 20, seconds: 20, said: `Clip number ${n} speech line.`, visual: null, reason: 'test', layout: 'fill', width: 1080, height: 1920, ...extra,
});
const TITLES = ['GTA 6 - First Clip Title Is Here', 'GTA 6 - Put the Law, Chase, Did', 'GTA 6 - Third Clip Title Here'];
const makeClips = () => TITLES.map((t, i) => clipOf(i + 1, { title: t, file: `clips/${t}.mp4`, ...(i === 1 ? { said: 'Everybody thinks they are jacked. We should move.', visual: 'Close-up of an old vehicle with a cigarette sign.', altTitles: [], fallback: true } : { altTitles: [`GTA 6: Alt ${i + 1}`] }) }));

// A private job with three clips ("clips" are small text files), its packs, and a second format in its own sub-folder.
async function makeJob(name, { clips = makeClips(), keywords, extra = true } = {}) {
  const jobDir = path.join(dir, name);
  keywords = keywords === undefined ? { main: 'GTA 6', focus: ['vice city'] } : keywords; // null = a job that never saved its keywords
  await createJobFolders(jobDir);
  for (const c of clips) {
    await writeFile(path.join(jobDir, c.file), `VIDEO ${c.title}`);
    // real packs, as the app writes them — except the bad clip's, which stands for a pack that is replaced
    await writeFile(path.join(jobDir, 'upload pack', `${path.basename(c.file, '.mp4')}.txt`), c.title === TITLES[1] ? 'old pack' : packText(c, c, 'GTA 6 - Test Video'));
  }
  await writeFile(path.join(jobDir, 'upload pack', 'ALL CLIPS.txt'), 'old all');
  await writeFile(path.join(jobDir, 'upload pack', 'upload pack.csv'), 'old csv');
  const meta = { number: 9, title: 'GTA 6 - Test Video', status: 'done', clipsRequested: 3, quality: 720, layout: 'fill', keywords, clips, notice: '', started: '2026-11-25T00:00:00.000Z' };
  if (extra) {
    await mkdir(path.join(jobDir, 'clips - blurred background'), { recursive: true });
    for (const c of clips) await writeFile(path.join(jobDir, 'clips - blurred background', path.basename(c.file)), `BLURRED ${c.title}`);
    meta.extraLayouts = { blur: { folder: 'clips - blurred background', width: 1080, height: 1920, clips: clips.length } };
  }
  await writeFile(path.join(jobDir, 'job info', 'job.json'), JSON.stringify(meta));
  await writeFile(path.join(jobDir, 'job info', 'log.txt'), '05:00:00  DONE — 3 clips saved\n');
  return jobDir;
}
const names = async (...subs) => (await readdir(path.join(...subs))).sort();
const metaOf = async (jobDir) => readJson(path.join(jobDir, 'job info', 'job.json'));
// The script runs as a separate program, started WITHOUT blocking this process: its questions go
// to the stand-in AI in this process, which can only answer while this process is free to do so.
const start = (jobDir, ...args) => promisify(execFile)(process.execPath, [SCRIPT, jobDir, ...args], { env, timeout: 60000, killSignal: 'SIGKILL' });
const run = async (jobDir, ...args) => (await start(jobDir, ...args)).stdout;
const runFail = async (jobDir, ...args) => { try { return (await start(jobDir, ...args)).stdout; } catch (e) { return `${e.stdout}${e.stderr}`; } };
const text = async (...subs) => readFile(path.join(...subs), 'utf8');
// every file of the job with the start of its content — to prove that nothing at all changed
const snapshot = async (root, rel = '') => {
  const out = {};
  for (const e of await readdir(path.join(root, rel), { withFileTypes: true })) {
    if (e.name === '.DS_Store') continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    out[r] = e.isDirectory() ? await snapshot(root, r) : (await readFile(path.join(root, r), 'utf8')).slice(0, 60);
  }
  return out;
};

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'cf-retitle-test-'));
  await writeFile(path.join(dir, 'keys.env'), `ZAI_API_KEY=${KEY}\n`);
  // the stand-in AI: it reads the clip numbers from the question and answers for each of them
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const parsed = JSON.parse(body);
      seen.push({ auth: req.headers.authorization, user: parsed.messages.at(-1).content });
      res.writeHead(mode === 'down' ? 500 : 200, { 'Content-Type': 'application/json' });
      if (mode === 'down') { res.end(JSON.stringify({ error: { message: 'stand-in is down' } })); return; }
      const numbers = [...parsed.messages.at(-1).content.matchAll(/^(\d+)\. \[/gm)].map((m) => Number(m[1]));
      const title = (n) => ({
        swap: { 1: 'GTA 6: Third Clip Title Here', 2: 'GTA 6: Put the Law, Chase, Did' }[n], // the first asked clip gets the other's name, and the other way round
        duplicate: 'GTA 6: Third Clip Title Here',
        foreign: 'GTA 6: Foreign Clip Title Here',
      }[mode] || `GTA 6: Fresh Title Number ${n} From The AI`);
      const alts = mode === 'samehook' ? ['GTA 6: Alt 1', 'GTA 6: Brand New Hook'] : ['GTA 6: Other Angle'];
      const clips = numbers.map((n) => ({ title: title(n), alt_titles: alts, description: `Clip ${n} shows a brand new description written by the stand-in service.`, tags: ['gta 6', 'vice city'] }));
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ clips }) } }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  env = {
    ...process.env,
    CLIPFACTORY_ENV_FILE: path.join(dir, 'keys.env'),
    CLIPFACTORY_ZAI_BASE: `http://127.0.0.1:${server.address().port}/chat/completions`,
    CLIPFACTORY_AI_WAIT_MS: '20',
    CLIPFACTORY_DATA_DIR: path.join(dir, 'jobs'), CLIPFACTORY_WORK_DIR: path.join(dir, 'work'), CLIPFACTORY_CACHE_DIR: path.join(dir, 'cache'),
  };
});
after(async () => {
  if (server) { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('one bad title is asked again: file, packs, combined files, record and the second format all follow', async () => {
  const jobDir = await makeJob('001 - Retitle one');
  const clips = makeClips();
  const askedBefore = seen.length;
  mode = 'good';

  // dry run first: the new title is shown, nothing is renamed
  const before = await snapshot(jobDir);
  const dry = await run(jobDir, '--only', '2', '--dry-run');
  assert.match(dry, /clip 2: "GTA 6 - Put the Law, Chase, Did"  →  "GTA 6 - Fresh Title Number 1 From The AI"/);
  assert.match(dry, /Dry run: nothing was renamed\./);
  const afterDry = await snapshot(jobDir);
  delete afterDry['job info']['job info/proposed titles.json']; // the only new thing: the saved proposal of this dry run
  assert.deepEqual(afterDry, before);
  assert.equal((await readJson(path.join(jobDir, 'job info', 'job.json'))).clips[1].title, TITLES[1]);
  const proposal = await readJson(path.join(jobDir, 'job info', 'proposed titles.json'));
  assert.deepEqual([proposal.before.map((c) => c.title), proposal.changes.map((ch) => [ch.n, ch.from, ch.to])], [TITLES, [[2, TITLES[1], 'GTA 6 - Fresh Title Number 1 From The AI']]]);

  const out = await run(jobDir, '--only', '2');
  assert.match(out, /Asking the AI for new titles for 1 of 3 clips of "GTA 6 - Test Video"/);
  assert.match(out, /Done: 1 clip renamed; titles, text packs and the job record are in line again\./);
  assert.ok(!out.includes(KEY), 'the key is never printed');

  // the AI was asked about clip 2 only, with what is said and what the picture shows
  assert.equal(seen.length - askedBefore, 2); // once for the dry run, once for real
  const last = seen.at(-1);
  assert.equal(last.auth, `Bearer ${KEY}`);
  assert.match(last.user, /1\. \[00:30-00:50\]\n   Said: "Everybody thinks they are jacked\. We should move\."/);
  assert.match(last.user, /Picture: Close-up of an old vehicle with a cigarette sign\./);
  assert.doesNotMatch(last.user, /Clip number 1 speech/);
  assert.doesNotMatch(last.user, /Put the Law, Chase, Did/); // the bad title is not shown to the AI as an example

  const NEW = 'GTA 6 - Fresh Title Number 1 From The AI'; // the AI numbers the clips as it is asked: one clip asked → number 1
  assert.deepEqual(await names(jobDir, 'clips'), ['GTA 6 - First Clip Title Is Here.mp4', `${NEW}.mp4`, 'GTA 6 - Third Clip Title Here.mp4']);
  assert.equal(await text(jobDir, 'clips', `${NEW}.mp4`), `VIDEO ${TITLES[1]}`); // the clip itself was moved, not made again
  assert.deepEqual(await names(jobDir, 'clips - blurred background'), ['GTA 6 - First Clip Title Is Here.mp4', `${NEW}.mp4`, 'GTA 6 - Third Clip Title Here.mp4']);
  assert.equal(await text(jobDir, 'clips - blurred background', `${NEW}.mp4`), `BLURRED ${TITLES[1]}`);

  assert.deepEqual(await names(jobDir, 'upload pack'), ['ALL CLIPS.txt', 'GTA 6 - First Clip Title Is Here.txt', `${NEW}.txt`, 'GTA 6 - Third Clip Title Here.txt', 'upload pack.csv']);
  assert.equal(await text(jobDir, 'upload pack', 'GTA 6 - First Clip Title Is Here.txt'), packText(clips[0], clips[0], 'GTA 6 - Test Video')); // the other clips' packs are not touched
  const pack = await text(jobDir, 'upload pack', `${NEW}.txt`);
  assert.match(pack, new RegExp(`^TITLE[^\\n]*\\n${NEW}\\n`));
  assert.match(pack, /1\. GTA 6: Other Angle\n/);
  assert.match(pack, /DESCRIPTION\nClip 1 shows a brand new description written by the stand-in service\./);
  assert.doesNotMatch(pack, /NOTE: the AI wrote no usable title/);
  const all = await text(jobDir, 'upload pack', 'ALL CLIPS.txt');
  assert.match(all, /^3 clips from: GTA 6 - Test Video\n/);
  assert.ok(all.includes(NEW) && !all.includes('Put the Law, Chase, Did.mp4'));
  assert.match(await text(jobDir, 'upload pack', 'upload pack.csv'), new RegExp(`"${NEW}\\.mp4","${NEW}"`));

  // the old text pack is kept, with a note
  assert.deepEqual(await names(jobDir, 'job info', 'old titles'), ['1']);
  assert.deepEqual(await names(jobDir, 'job info', 'old titles', '1'), ['GTA 6 - Put the Law, Chase, Did.txt', 'README.txt']);
  assert.equal(await text(jobDir, 'job info', 'old titles', '1', 'GTA 6 - Put the Law, Chase, Did.txt'), 'old pack');
  assert.match(await text(jobDir, 'job info', 'old titles', '1', 'README.txt'), /kept only so that nothing is lost/);

  const meta = await readJson(path.join(jobDir, 'job info', 'job.json'));
  assert.equal(meta.clips[2].title, TITLES[2]);
  assert.deepEqual(meta.clips[0], clips[0]); // untouched clips: the record is exactly as it was
  assert.deepEqual(meta.clips[2], clips[2]);
  assert.deepEqual([meta.clips[1].title, meta.clips[1].file, meta.clips[1].fileStem], [NEW, `clips/${NEW}.mp4`, NEW]);
  assert.deepEqual([meta.clips[1].altTitles, meta.clips[1].fallback, meta.clips[1].untitled, meta.clips[1].start, meta.clips[1].end, meta.clips[1].said], [['GTA 6: Other Angle'], false, false, 30, 50, 'Everybody thinks they are jacked. We should move.']);
  assert.match(meta.clips[1].description, /^Clip 1 shows a brand new description/);
  assert.deepEqual([meta.number, meta.status, meta.notice, meta.keywords], [9, 'done', '', { main: 'GTA 6', focus: ['vice city'] }]);
  assert.deepEqual(meta.extraLayouts, { blur: { folder: 'clips - blurred background', width: 1080, height: 1920, clips: 3 } });
  const log = await text(jobDir, 'job info', 'log.txt');
  assert.match(log, /^05:00:00  DONE — 3 clips saved\n/);
  assert.match(log, /the AI wrote new titles for 1 clip \(#2: "GTA 6 - Put the Law, Chase, Did" → "GTA 6 - Fresh Title Number 1 From The AI"\)/);
  assert.ok(!(await names(jobDir, 'clips')).includes('.renaming')); // no staging folder left
});

test('when the AI again writes nothing usable, the present title stays and nothing changes', async () => {
  const jobDir = await makeJob('002 - AI down');
  const before = await snapshot(jobDir);
  mode = 'down';
  const out = await run(jobDir, '--only', '2');
  assert.match(out, /clip 2: the AI again wrote no usable title — its present title is kept: "GTA 6 - Put the Law, Chase, Did"/);
  assert.match(out, /Nothing to change\./);
  assert.deepEqual(await snapshot(jobDir), before);
  mode = 'good';
});

test('wrong numbers, a missing job or a missing keyword → a clear message, nothing touched', async () => {
  const jobDir = await makeJob('003 - Wrong input');
  const before = await snapshot(jobDir);
  for (const only of ['0', '4', 'x', '2,']) assert.match(await runFail(jobDir, '--only', only), /--only takes clip numbers from 1 to 3 .*Nothing was changed\./);
  assert.match(await runFail(jobDir, '--everywhere'), /Usage: node scripts\/retitle-job\.mjs/);
  assert.match(await runFail(path.join(dir, 'no-such-job')), /Usage: node scripts\/retitle-job\.mjs/);
  assert.deepEqual(await snapshot(jobDir), before);
  const none = await makeJob('004 - No keyword', { keywords: null, extra: false });
  assert.match(await runFail(none, '--only', '2'), /Cannot find which keyword this job was made with.*Nothing was changed\./);
});

test('a new title that is already the title of another clip gets a number, so it can never replace that clip', async () => {
  const jobDir = await makeJob('005 - Same title');
  mode = 'duplicate';
  await run(jobDir, '--only', '2');
  assert.deepEqual(await names(jobDir, 'clips'), ['GTA 6 - First Clip Title Is Here.mp4', 'GTA 6 - Third Clip Title Here 2.mp4', 'GTA 6 - Third Clip Title Here.mp4']);
  assert.equal(await text(jobDir, 'clips', 'GTA 6 - Third Clip Title Here.mp4'), `VIDEO ${TITLES[2]}`); // clip 3 itself is untouched
  assert.equal(await text(jobDir, 'clips', 'GTA 6 - Third Clip Title Here 2.mp4'), `VIDEO ${TITLES[1]}`); // and clip 2 carries its number
  const meta = await readJson(path.join(jobDir, 'job info', 'job.json'));
  assert.equal(meta.clips[1].title, 'GTA 6 - Third Clip Title Here 2');
  assert.equal(meta.clips[1].file, 'clips/GTA 6 - Third Clip Title Here 2.mp4');
  mode = 'good';
});

test("two clips that get each other's old names are both kept (renamed in two steps)", async () => {
  const jobDir = await makeJob('006 - Swap');
  mode = 'swap';
  const out = await run(jobDir, '--only', '2,3');
  assert.match(out, /Done: 2 clips renamed/);
  assert.equal(await text(jobDir, 'clips', 'GTA 6 - Third Clip Title Here.mp4'), `VIDEO ${TITLES[1]}`); // the video of clip 2 now has clip 3's old name…
  assert.equal(await text(jobDir, 'clips', 'GTA 6 - Put the Law, Chase, Did.mp4'), `VIDEO ${TITLES[2]}`); // …and clip 3's video has clip 2's old name
  const meta = await readJson(path.join(jobDir, 'job info', 'job.json'));
  assert.deepEqual(meta.clips.map((c) => [c.title, c.start]), [['GTA 6 - First Clip Title Is Here', 0], ['GTA 6 - Third Clip Title Here', 30], ['GTA 6 - Put the Law, Chase, Did', 60]]);
  // the text packs: every old pack is put away BEFORE a new one is written under that name
  const clips = makeClips();
  const packOfClip2 = await text(jobDir, 'upload pack', 'GTA 6 - Third Clip Title Here.txt'); // now clip 2's new pack
  assert.match(packOfClip2, /\nGTA 6 - Third Clip Title Here\n/);
  assert.match(packOfClip2, /DESCRIPTION\nClip 1 shows a brand new description/); // clip 2 was the first clip asked
  const packOfClip3 = await text(jobDir, 'upload pack', 'GTA 6 - Put the Law, Chase, Did.txt'); // now clip 3's new pack
  assert.match(packOfClip3, /DESCRIPTION\nClip 2 shows a brand new description/);
  // …and the archive holds the real old packs, not a new one written under an old name
  assert.equal(await text(jobDir, 'job info', 'old titles', '1', 'GTA 6 - Third Clip Title Here.txt'), packText(clips[2], clips[2], 'GTA 6 - Test Video'));
  assert.equal(await text(jobDir, 'job info', 'old titles', '1', 'GTA 6 - Put the Law, Chase, Did.txt'), 'old pack');
  assert.match(await text(jobDir, 'upload pack', 'ALL CLIPS.txt'), /GTA 6 - Third Clip Title Here\.mp4\n=+\nTITLE[^\n]*\nGTA 6 - Third Clip Title Here\n/);
  mode = 'good';
});

test('a title change that was interrupted after a clip was moved aside is finished by the next start — no clip lost', async () => {
  const jobDir = await makeJob('010 - Interrupted');
  const clips = makeClips();
  const NEW = 'GTA 6 - Fresh Title Number 1 From The AI';
  const planned = clips.map((c, i) => (i === 1 ? { ...c, title: NEW, file: `clips/${NEW}.mp4`, description: 'the planned description' } : c));
  // the state a crash leaves after step 1: the clip sits in the staging folder, the plan is on disk, nothing else happened
  const staging = path.join(jobDir, 'clips', '.renaming');
  await mkdir(staging, { recursive: true });
  await rename(path.join(jobDir, clips[1].file), path.join(staging, '0'));
  await writeFile(path.join(staging, 'plan.json'), JSON.stringify({ moves: [{ key: '0', from: path.basename(clips[1].file), to: `${NEW}.mp4` }], extras: ['clips - blurred background'], clips: planned, logLine: 'TEST: the interrupted change' }));
  const out = await run(jobDir, '--only', '1', '--dry-run'); // any start of a title script finishes it first
  assert.match(out, /An interrupted title change of this job was finished first \(nothing was lost\)\./);
  assert.deepEqual(await names(jobDir, 'clips'), ['GTA 6 - First Clip Title Is Here.mp4', `${NEW}.mp4`, 'GTA 6 - Third Clip Title Here.mp4']);
  assert.equal(await text(jobDir, 'clips', `${NEW}.mp4`), `VIDEO ${TITLES[1]}`); // the same clip, under its planned name
  assert.equal(await text(jobDir, 'clips - blurred background', `${NEW}.mp4`), `BLURRED ${TITLES[1]}`); // and the second format too
  assert.ok(!(await names(jobDir, 'clips')).includes('.renaming'));
  assert.ok(!(await names(jobDir, 'clips - blurred background')).includes('.renaming'));
  const meta = await readJson(path.join(jobDir, 'job info', 'job.json'));
  assert.deepEqual([meta.clips[1].title, meta.clips[1].file, meta.clips[1].description], [NEW, `clips/${NEW}.mp4`, 'the planned description']);
  assert.equal(await text(jobDir, 'upload pack', `${NEW}.txt`), packText(planned[1], planned[1], 'GTA 6 - Test Video'));
  assert.equal(await text(jobDir, 'job info', 'old titles', '1', 'GTA 6 - Put the Law, Chase, Did.txt'), 'old pack');
  assert.match(await text(jobDir, 'job info', 'log.txt'), /TEST: the interrupted change/);
  // an empty staging folder (nothing had been moved yet) is simply cleared
  await mkdir(path.join(jobDir, 'clips', '.renaming'), { recursive: true });
  const before = await snapshot(jobDir);
  const again = await run(jobDir, '--only', '2');
  assert.doesNotMatch(again, /interrupted title change/);
  assert.ok(!(await names(jobDir, 'clips')).includes('.renaming'));
});

test('interrupted right after the renames (record already new, old text packs still under their old names): the old packs are still put away', async () => {
  const jobDir = await makeJob('017 - Interrupted before the packs');
  const clips = makeClips();
  const NEW = 'GTA 6 - Fresh Title Number 1 From The AI';
  const planned = clips.map((c, i) => (i === 1 ? { ...c, title: NEW, file: `clips/${NEW}.mp4`, description: 'the planned description' } : c));
  // the state a crash leaves after step 2 and the record write: the clip has its new name, the old pack is still there
  const staging = path.join(jobDir, 'clips', '.renaming');
  await mkdir(staging, { recursive: true });
  await rename(path.join(jobDir, clips[1].file), path.join(jobDir, 'clips', `${NEW}.mp4`));
  await rename(path.join(jobDir, 'clips - blurred background', path.basename(clips[1].file)), path.join(jobDir, 'clips - blurred background', `${NEW}.mp4`));
  await writeFile(path.join(staging, 'step 1 done'), '');
  await writeFile(path.join(staging, 'plan.json'), JSON.stringify({ moves: [{ key: '0', from: path.basename(clips[1].file), to: `${NEW}.mp4` }], extras: ['clips - blurred background'], clips: planned, oldFiles: clips.map((c) => c.file), logLine: 'TEST: interrupted before the packs' }));
  await writeJson(path.join(jobDir, 'job info', 'job.json'), { ...(await metaOf(jobDir)), clips: planned });
  const out = await run(jobDir, '--only', '1', '--dry-run');
  assert.match(out, /finished first \(nothing was lost\)/);
  assert.equal(await text(jobDir, 'clips', `${NEW}.mp4`), `VIDEO ${TITLES[1]}`);
  assert.equal(await text(jobDir, 'upload pack', `${NEW}.txt`), packText(planned[1], planned[1], 'GTA 6 - Test Video'));
  assert.equal(await text(jobDir, 'job info', 'old titles', '1', 'GTA 6 - Put the Law, Chase, Did.txt'), 'old pack'); // found under its OLD name and kept
  assert.ok(!(await names(jobDir, 'upload pack')).includes('GTA 6 - Put the Law, Chase, Did.txt')); // nothing stale left behind
  assert.match(await text(jobDir, 'job info', 'log.txt'), /TEST: interrupted before the packs/);
});

test('interrupted in the middle of swapping two names: both clips come out whole, each under its planned name', async () => {
  const jobDir = await makeJob('011 - Interrupted swap');
  const clips = makeClips();
  const A = path.basename(clips[1].file); // clip 2's old name
  const B = path.basename(clips[2].file); // clip 3's old name
  const planned = clips.map((c, i) => (i === 1 ? { ...c, title: TITLES[2], file: `clips/${B}` } : i === 2 ? { ...c, title: TITLES[1], file: `clips/${A}` } : c));
  // step 1 done for both; step 2 done for the first: clip 2's video already sits under clip 3's old name
  const staging = path.join(jobDir, 'clips', '.renaming');
  await mkdir(staging, { recursive: true });
  await rename(path.join(jobDir, 'clips', A), path.join(staging, '0'));
  await rename(path.join(jobDir, 'clips', B), path.join(staging, '1'));
  await rename(path.join(staging, '0'), path.join(jobDir, 'clips', B));
  await writeFile(path.join(staging, 'step 1 done'), '');
  await writeFile(path.join(staging, 'plan.json'), JSON.stringify({ moves: [{ key: '0', from: A, to: B }, { key: '1', from: B, to: A }], extras: ['clips - blurred background'], clips: planned, logLine: 'TEST: the interrupted swap' }));
  const out = await run(jobDir, '--only', '1', '--dry-run');
  assert.match(out, /finished first \(nothing was lost\)/);
  assert.equal(await text(jobDir, 'clips', B), `VIDEO ${TITLES[1]}`); // clip 2's video under clip 3's old name…
  assert.equal(await text(jobDir, 'clips', A), `VIDEO ${TITLES[2]}`); // …and clip 3's video under clip 2's old name
  assert.equal(await text(jobDir, 'clips - blurred background', B), `BLURRED ${TITLES[1]}`);
  assert.equal(await text(jobDir, 'clips - blurred background', A), `BLURRED ${TITLES[2]}`);
  assert.ok(!(await names(jobDir, 'clips')).includes('.renaming'));
  assert.deepEqual((await readJson(path.join(jobDir, 'job info', 'job.json'))).clips.map((c) => c.title), [TITLES[0], TITLES[2], TITLES[1]]);
});

test("a file that is in the way but is not one of this job's clips stops everything before anything is renamed", async () => {
  const jobDir = await makeJob('007 - Foreign file');
  await writeFile(path.join(jobDir, 'clips', 'GTA 6 - Foreign Clip Title Here.mp4'), 'SOMEONE ELSES CLIP');
  mode = 'foreign';
  const out = await runFail(jobDir, '--only', '2');
  assert.match(out, /A clip named "GTA 6 - Foreign Clip Title Here\.mp4" already exists in this folder but does not belong to this job — stopped\. Nothing was changed\./);
  assert.deepEqual(await names(jobDir, 'clips'), ['GTA 6 - First Clip Title Is Here.mp4', 'GTA 6 - Foreign Clip Title Here.mp4', 'GTA 6 - Put the Law, Chase, Did.mp4', 'GTA 6 - Third Clip Title Here.mp4']);
  assert.equal(await text(jobDir, 'clips', 'GTA 6 - Foreign Clip Title Here.mp4'), 'SOMEONE ELSES CLIP');
  assert.equal(await text(jobDir, 'upload pack', 'GTA 6 - Put the Law, Chase, Did.txt'), 'old pack');
  assert.equal((await readJson(path.join(jobDir, 'job info', 'job.json'))).clips[1].title, TITLES[1]);
  mode = 'good';
});

test('facts checked by a person are given to the AI, kept with the clip and shown in its text pack', async () => {
  const jobDir = await makeJob('009 - With facts');
  const askedBefore = seen.length;
  const out = await run(jobDir, '--only', '2', '--facts', "On-screen subtitles: 'Get in the car' and 'Look what the law chased in'.  A dark car arrives.");
  assert.match(out, /clip 2: "GTA 6 - Put the Law, Chase, Did"  →  "GTA 6 - Fresh Title Number 1 From The AI"/);
  assert.match(seen.at(-1).user, /Picture: Close-up of an old vehicle with a cigarette sign\. Checked against the clip itself: On-screen subtitles: 'Get in the car' and 'Look what the law chased in'\. A dark car arrives\./);
  assert.equal(seen.length - askedBefore, 1);
  const meta = await readJson(path.join(jobDir, 'job info', 'job.json'));
  assert.match(meta.clips[1].visual, /^Close-up of an old vehicle with a cigarette sign\. Checked against the clip itself: On-screen subtitles/);
  assert.match(await text(jobDir, 'upload pack', 'GTA 6 - Fresh Title Number 1 From The AI.txt'), /What the picture shows: .*Checked against the clip itself: On-screen subtitles/);
  assert.equal(meta.clips[0].visual, null); // other clips: nothing added
  // facts describe one clip
  const before = await snapshot(jobDir);
  assert.match(await runFail(jobDir, '--only', '1,3', '--facts', 'something'), /--facts describes one clip.*Nothing was changed\./);
  assert.match(await runFail(jobDir, '--facts', 'something'), /--facts describes one clip.*Nothing was changed\./);
  assert.deepEqual(await snapshot(jobDir), before);
});

test('every clip can be asked again at once', async () => {
  const jobDir = await makeJob('008 - All');
  const out = await run(jobDir);
  assert.match(out, /Asking the AI for new titles for 3 of 3 clips/);
  assert.match(out, /Done: 3 clips renamed/);
  assert.deepEqual(await names(jobDir, 'clips'), ['GTA 6 - Fresh Title Number 1 From The AI.mp4', 'GTA 6 - Fresh Title Number 2 From The AI.mp4', 'GTA 6 - Fresh Title Number 3 From The AI.mp4']);
  assert.deepEqual(await names(jobDir, 'job info', 'old titles', '1'), ['GTA 6 - First Clip Title Is Here.txt', 'GTA 6 - Put the Law, Chase, Did.txt', 'GTA 6 - Third Clip Title Here.txt', 'README.txt']);
});

test('the dry run saves its proposal; --apply applies exactly that, without asking the AI again', async () => {
  const jobDir = await makeJob('012 - Apply');
  const askedBefore = seen.length;
  const dry = await run(jobDir, '--only', '2', '--dry-run');
  const proposed = dry.match(/→  "([^"]+)"/)[1];
  assert.equal(proposed, 'GTA 6 - Fresh Title Number 1 From The AI');
  assert.match(dry, /This proposal is saved — apply exactly these titles with:  --apply/);
  assert.equal(seen.length - askedBefore, 1);
  // the AI would answer differently now — the proposal must still be what is applied
  mode = 'foreign';
  const out = await run(jobDir, '--apply');
  assert.equal(seen.length - askedBefore, 1, 'the AI was not asked again');
  assert.match(out, /applied as shown\./);
  assert.deepEqual(await names(jobDir, 'clips'), ['GTA 6 - First Clip Title Is Here.mp4', `${proposed}.mp4`, 'GTA 6 - Third Clip Title Here.mp4']);
  assert.equal((await readJson(path.join(jobDir, 'job info', 'job.json'))).clips[1].title, proposed);
  mode = 'good';
  // without a proposal, or with other options, or on a job that changed since: refused, nothing touched
  const fresh = await makeJob('013 - No proposal');
  assert.match(await runFail(fresh, '--apply'), /There is no saved proposal for this job — run with --dry-run first\./);
  assert.match(await runFail(fresh, '--apply', '--only', '2'), /--apply cannot be combined with/);
  assert.match(await runFail(fresh, '--apply', '--dry-run'), /--apply cannot be combined with/);
  const changed = await makeJob('014 - Changed job');
  await run(changed, '--only', '2', '--dry-run');
  const meta = await readJson(path.join(changed, 'job info', 'job.json'));
  const before = await snapshot(changed);
  assert.match(await runFail(changed, '--apply'), /applied as shown\./); // nothing changed → the proposal still applies
  await run(changed, '--only', '3', '--dry-run');
  const edited = await readJson(path.join(changed, 'job info', 'job.json'));
  edited.clips[0].tags = ['gta 6', 'edited by hand']; // a change outside the titles must also be noticed
  await writeFile(path.join(changed, 'job info', 'job.json'), JSON.stringify(edited));
  const beforeHandEdit = await snapshot(changed);
  assert.match(await runFail(changed, '--apply'), /This job changed since the proposal was made — run with --dry-run again\./);
  assert.deepEqual(await snapshot(changed), beforeHandEdit);
});

test('a missing clip file stops before the AI is asked; a hook title another clip already has is not given again', async () => {
  const missing = await makeJob('015 - Missing clip');
  await rm(path.join(missing, 'clips', `${TITLES[2]}.mp4`));
  const askedBefore = seen.length;
  assert.match(await runFail(missing, '--only', '2'), /Missing clip file: clips\/GTA 6 - Third Clip Title Here\.mp4 — stopped\. Nothing was changed\./);
  assert.equal(seen.length, askedBefore); // nobody was asked

  const jobDir = await makeJob('016 - Same hook title');
  mode = 'samehook';
  await run(jobDir, '--only', '2');
  const meta = await readJson(path.join(jobDir, 'job info', 'job.json'));
  assert.deepEqual(meta.clips[0].altTitles, ['GTA 6: Alt 1']); // clip 1 keeps its hook title…
  assert.deepEqual(meta.clips[1].altTitles, ['GTA 6: Brand New Hook']); // …so it is not given to clip 2 as well
  mode = 'good';
});
