// Shared by the two scripts that change the titles of an EXISTING job's clips:
// refit-job-titles.mjs (no AI: the present titles in the current shape) and
// retitle-job.mjs (the AI writes new titles). Not a program on its own.
//
// Safety of the clips comes from three rules, all covered by tests/retitle.test.mjs:
//   1. every check runs before the first file is moved;
//   2. renames go in two steps (old name → staging → new name), so names that swap or shift can
//      never overwrite each other;
//   3. the plan is written to disk first, so a run that is interrupted (app closed, power cut)
//      is simply finished by the next start of either script — no clip is ever lost.
import { readdir, readFile, writeFile, rename, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { packText, packCsv } from '../lib/packs.mjs';
import { writeJson } from '../lib/storage.mjs';

export const metaFileOf = (jobDir) => path.join(jobDir, 'job info', 'job.json');
const stagingOf = (dir) => path.join(dir, '.renaming'); // inside a clips folder, where the app never looks for clips
const planFileOf = (jobDir) => path.join(stagingOf(path.join(jobDir, 'clips')), 'plan.json');
const extraFolders = (meta) => Object.values(meta.extraLayouts || {}).map((extra) => String(extra?.folder || '')).filter(Boolean);

// Move clips to their new names in two steps. Each step is safe to repeat, so this also finishes
// a run that was interrupted in the middle of it:
//   step 1 — every clip that is still under its old name goes to the staging folder (as "<key>");
//            when step 1 is complete, a marker file says so;
//   step 2 — everything staged moves to its new name.
// After step 1 no old name that is a source is left in the folder, so a file in the way in
// step 2 can only be one that does not belong to this job: then it stops and nothing is lost.
async function place(dir, moves) {
  const staging = stagingOf(dir);
  const marker = path.join(staging, 'step 1 done');
  if (!existsSync(marker)) {
    for (const m of moves) {
      if (!existsSync(path.join(dir, m.from)) || existsSync(path.join(staging, m.key))) continue;
      await mkdir(staging, { recursive: true });
      await rename(path.join(dir, m.from), path.join(staging, m.key));
    }
    if (moves.length) { await mkdir(staging, { recursive: true }); await writeFile(marker, ''); }
  }
  for (const m of moves) {
    const staged = path.join(staging, m.key);
    if (!existsSync(staged)) continue; // already in place
    if (existsSync(path.join(dir, m.to))) throw new Error(`Could not finish the renaming: a file named "${m.to}" is in the way in "${path.basename(dir)}" and does not belong to this job. Nothing was lost — the clip is kept in the folder ".renaming" there.`);
    await rename(staged, path.join(dir, m.to));
  }
}

// Finish a title change of this job that was interrupted. Returns true when there was one.
export async function finishInterrupted(jobDir) {
  const clipsStaging = stagingOf(path.join(jobDir, 'clips'));
  if (!existsSync(clipsStaging)) return false;
  if (!existsSync(planFileOf(jobDir))) { await rm(clipsStaging, { recursive: true, force: true }); return false; } // nothing had been moved yet
  const plan = JSON.parse(await readFile(planFileOf(jobDir), 'utf8'));
  const meta = JSON.parse(await readFile(metaFileOf(jobDir), 'utf8'));
  await complete(jobDir, meta, plan.clips, plan.moves, plan.extras, plan.logLine, plan.oldFiles);
  return true;
}

// The job record and the keywords it was made with. An interrupted title change is finished
// first, and every clip file must be there — both before anything is asked or changed.
// Throws a plain message otherwise. Keywords found only in the old log line are written back
// into the record (`meta.keywords`), so the job remembers them.
export async function readJob(jobDir) {
  const resumed = await finishInterrupted(jobDir);
  const meta = JSON.parse(await readFile(metaFileOf(jobDir), 'utf8'));
  if (!Array.isArray(meta.clips) || !meta.clips.length) return { meta, keywords: null, resumed }; // the scripts say so and stop before anything else
  for (const c of meta.clips) {
    // the script that calls this adds "Nothing was changed."
    if (!existsSync(path.join(jobDir, String(c.file)))) throw new Error(`Missing clip file: ${c.file} — stopped.`);
  }
  if (!meta.keywords) {
    // older jobs: the log line 'Main keyword: "…" — also: a, b, c.'
    const log = await readFile(path.join(jobDir, 'job info', 'log.txt'), 'utf8').catch(() => '');
    const m = log.match(/Main keyword: "([^"]+)"(?: — also: ([^.]+(?:\.[^,\s]+)*))?\.?\n/);
    if (!m) throw new Error('Cannot find which keyword this job was made with (neither in job.json nor in log.txt).');
    meta.keywords = { main: m[1], focus: m[2] ? m[2].split(/,\s*/).filter(Boolean) : [] };
  }
  return { meta, keywords: meta.keywords, resumed };
}

// Give the clips of a job their new titles. `clips` is the job's FULL clip list in the job's
// order; each clip carries its new title (which is its file name) in `title`/`file`, and the
// text that goes with it (`altTitles`, `description`, `tags`, `hashtags`).
// Everything is checked first — a missing clip, a name already taken by a file that is not one
// of this job's clips — and only when all is fine is anything renamed. The old text packs are
// kept in "job info/old titles/<n>/". Returns what was changed.
export async function applyTitles(jobDir, meta, clips, { logLine }) {
  if (clips.length !== meta.clips.length) throw new Error('applyTitles needs the full clip list of the job, in its order.');
  const clipsDir = path.join(jobDir, 'clips');
  const lower = (s) => String(s).toLowerCase();
  const plan = clips.map((c, i) => ({ oldName: path.basename(String(meta.clips[i].file)), newName: path.basename(String(c.file)) }));

  // 1. every check, before anything is touched
  if (existsSync(stagingOf(clipsDir))) throw new Error('An earlier title change of this job was interrupted and could not be finished — read the folder "clips/.renaming". Nothing was changed.');
  const onDisk = new Set((await readdir(clipsDir).catch(() => [])).filter((f) => /\.mp4$/i.test(f)).map(lower));
  const newNames = new Set();
  for (const p of plan) {
    if (!existsSync(path.join(clipsDir, p.oldName))) throw new Error(`Missing clip file: ${path.join('clips', p.oldName)} — stopped. Nothing was changed.`);
    if (newNames.has(lower(p.newName))) throw new Error(`Two clips would get the same name "${p.newName}" — stopped. Nothing was changed.`);
    newNames.add(lower(p.newName));
    // the new name may be taken only by a clip of this job that is renamed too; any other file in the way is not ours
    if (lower(p.newName) !== lower(p.oldName) && onDisk.has(lower(p.newName)) && !plan.some((q) => lower(q.oldName) === lower(p.newName))) {
      throw new Error(`A clip named "${p.newName}" already exists in this folder but does not belong to this job — stopped. Nothing was changed.`);
    }
  }
  const moves = plan.filter((p) => p.newName !== p.oldName).map((p, k) => ({ key: String(k), from: p.oldName, to: p.newName }));
  const changes = await complete(jobDir, meta, clips, moves, extraFolders(meta), logLine(moves.length));
  return { renamed: moves.length, changes };
}

// The second half, shared with finishInterrupted: files, record, text packs, combined files, log.
// Every step here can be repeated safely.
// `oldFiles` = the clips' file paths before the change (the plan remembers them, so the old text
// packs are found even when this runs again after the record was already rewritten).
async function complete(jobDir, meta, clips, moves, extras, logText, oldFiles = meta.clips.map((c) => String(c.file))) {
  const clipsDir = path.join(jobDir, 'clips');
  const packDir = path.join(jobDir, 'upload pack');
  const plural = (n) => (n === 1 ? '' : 's');

  // 2. the plan goes to disk first; then the clips (and the same clips in another format)
  if (moves.length) {
    const staging = stagingOf(clipsDir);
    await mkdir(staging, { recursive: true });
    await writeJson(planFileOf(jobDir), { moves, extras, clips, oldFiles, logLine: logText });
    await place(clipsDir, moves);
    for (const folder of extras) if (existsSync(path.join(jobDir, folder))) await place(path.join(jobDir, folder), moves); // the same clips in another format
    await writeJson(metaFileOf(jobDir), { ...meta, clips }); // files and record are in step from here on
  }

  // 3. the text packs. Every old pack that changes is put away first (into "job info/old
  //    titles/<n>/"), and only then are the new ones written — a new pack may have the name of
  //    another clip's old pack.
  const packs = [];
  for (let i = 0; i < clips.length; i++) {
    const oldPack = path.join(packDir, path.basename(String(oldFiles[i])).replace(/\.mp4$/i, '') + '.txt');
    const newPack = path.join(packDir, path.basename(String(clips[i].file)).replace(/\.mp4$/i, '') + '.txt');
    const text = packText(clips[i], clips[i], meta.title);
    const oldText = existsSync(oldPack) ? await readFile(oldPack, 'utf8') : null;
    if (oldText === text && oldPack === newPack) continue; // nothing changes for this clip
    packs.push({ oldPack, newPack, text, oldText });
  }
  let archive = null;
  if (packs.some((x) => x.oldText !== null)) {
    let n = 1;
    while (existsSync(path.join(jobDir, 'job info', 'old titles', String(n)))) n++;
    archive = path.join(jobDir, 'job info', 'old titles', String(n));
    await mkdir(archive, { recursive: true });
    for (const p of packs) {
      if (p.oldText === null) continue;
      const kept = path.join(archive, path.basename(p.oldPack));
      if (p.oldPack !== p.newPack) await rename(p.oldPack, kept);
      else await writeFile(kept, p.oldText); // same name: the pack is rewritten in place, the old text is copied away
    }
    await writeFile(path.join(archive, 'README.txt'), `These text pack${plural(packs.length)} were replaced on ${new Date().toLocaleString('en-GB')} when the titles of this job were changed.\nThey are kept only so that nothing is lost (old titles, hook titles, descriptions and tags).\n`);
  }
  for (const p of packs) await writeFile(p.newPack, p.text);

  // 4. the combined files, the record and the log; then the plan is no longer needed
  const block = (c) => `${'='.repeat(70)}\n${path.basename(c.file)}\n${'='.repeat(70)}\n${packText(c, c, meta.title)}`;
  await writeFile(path.join(packDir, 'ALL CLIPS.txt'), `${clips.length} clip${plural(clips.length)} from: ${meta.title}\n\n` + clips.map(block).join('\n'));
  await writeFile(path.join(packDir, 'upload pack.csv'), packCsv(clips.map((c) => ({ ...c, file: path.basename(c.file), videoTitle: meta.title }))));
  await writeJson(metaFileOf(jobDir), { ...meta, clips });
  await writeFile(path.join(jobDir, 'job info', 'log.txt'), `\n${logText}\n`, { flag: 'a' });
  await rm(stagingOf(clipsDir), { recursive: true, force: true });
  for (const folder of extras) await rm(stagingOf(path.join(jobDir, folder)), { recursive: true, force: true });
  return packs.map((p) => ({ from: path.basename(p.oldPack), to: path.basename(p.newPack) }));
}
