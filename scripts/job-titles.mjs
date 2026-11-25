// Shared by the two scripts that change the titles of an EXISTING job's clips:
// refit-job-titles.mjs (no AI: the present titles in the current shape) and
// retitle-job.mjs (the AI writes new titles). Not a program on its own.
import { readdir, readFile, writeFile, rename, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { packText, packCsv } from '../lib/packs.mjs';
import { writeJson } from '../lib/storage.mjs';

export const metaFileOf = (jobDir) => path.join(jobDir, 'job info', 'job.json');

// The job record and the keywords it was made with. Throws a plain message when the keywords
// cannot be found — call it before anything is changed. Keywords found only in the old log
// line are written back into the record (`meta.keywords`), so the job remembers them.
export async function readJob(jobDir) {
  const meta = JSON.parse(await readFile(metaFileOf(jobDir), 'utf8'));
  if (!Array.isArray(meta.clips) || !meta.clips.length) return { meta, keywords: null }; // the scripts say so and stop before anything else
  if (!meta.keywords) {
    // older jobs: the log line 'Main keyword: "…" — also: a, b, c.'
    const log = await readFile(path.join(jobDir, 'job info', 'log.txt'), 'utf8').catch(() => '');
    const m = log.match(/Main keyword: "([^"]+)"(?: — also: ([^.]+(?:\.[^,\s]+)*))?\.?\n/);
    if (!m) throw new Error('Cannot find which keyword this job was made with (neither in job.json nor in log.txt).');
    meta.keywords = { main: m[1], focus: m[2] ? m[2].split(/,\s*/).filter(Boolean) : [] };
  }
  return { meta, keywords: meta.keywords };
}

// Give the clips of a job their new titles. `clips` is the job's FULL clip list in the job's
// order; each clip carries its new title (which is its file name) in `title`/`file`, and the
// text that goes with it (`altTitles`, `description`, `tags`, `hashtags`).
// Everything is checked first — a missing clip, a name already taken by a file that is not one
// of this job's clips, an interrupted earlier renaming — and only when all is fine is anything
// renamed. The old text packs are kept in "job info/old titles/<n>/". Returns what was changed.
export async function applyTitles(jobDir, meta, clips, { logLine }) {
  if (clips.length !== meta.clips.length) throw new Error('applyTitles needs the full clip list of the job, in its order.');
  const clipsDir = path.join(jobDir, 'clips');
  const packDir = path.join(jobDir, 'upload pack');
  const staging = path.join(clipsDir, '.renaming'); // inside "clips/", where the app never looks for clips
  const stop = (message) => { throw new Error(`${message} Nothing was changed.`); };
  const plural = (n) => (n === 1 ? '' : 's');
  const lower = (s) => s.toLowerCase();
  const plan = clips.map((c, i) => {
    const oldName = path.basename(String(meta.clips[i].file));
    const newName = path.basename(String(c.file));
    return { c, oldName, newName, oldFile: path.join(clipsDir, oldName), newFile: path.join(clipsDir, newName), oldPack: path.join(packDir, oldName.replace(/\.mp4$/i, '') + '.txt'), newPack: path.join(packDir, newName.replace(/\.mp4$/i, '') + '.txt') };
  });

  // 1. every check, before anything is touched
  if (existsSync(staging)) stop(`The folder "clips/.renaming" holds clips of an earlier renaming that was interrupted — move its files up into the clips folder, then run this again.`);
  const onDisk = new Set((await readdir(clipsDir).catch(() => [])).filter((f) => /\.mp4$/i.test(f)).map(lower));
  const newNames = new Set();
  for (const p of plan) {
    if (!existsSync(p.oldFile)) stop(`Missing clip file: ${path.join('clips', p.oldName)} — stopped.`);
    if (newNames.has(lower(p.newName))) stop(`Two clips would get the same name "${p.newName}" — stopped.`);
    newNames.add(lower(p.newName));
    // the new name may be taken only by a clip of this job that is renamed too; any other file in the way is not ours
    if (lower(p.newName) !== lower(p.oldName) && onDisk.has(lower(p.newName)) && !plan.some((q) => lower(q.oldName) === lower(p.newName))) {
      stop(`A clip named "${p.newName}" already exists in this folder but does not belong to this job — stopped.`);
    }
  }

  // 2. the clips are renamed in two steps (through the staging folder), so names that swap or
  //    shift can never overwrite each other
  const renamed = plan.filter((p) => p.newName !== p.oldName);
  if (renamed.length) {
    await mkdir(staging, { recursive: true });
    for (const p of renamed) await rename(p.oldFile, path.join(staging, p.newName));
    for (const p of renamed) await rename(path.join(staging, p.newName), p.newFile);
    await rm(staging, { recursive: true, force: true });
    // the same clips in another format (their own sub-folder) get the same new names
    for (const extra of Object.values(meta.extraLayouts || {})) {
      const dir = path.join(jobDir, String(extra?.folder || ''));
      for (const p of renamed) if (existsSync(path.join(dir, p.oldName))) await rename(path.join(dir, p.oldName), path.join(dir, p.newName));
    }
  }

  // 3. the text packs; a pack that changes has its old version kept in "job info/old titles/<n>/"
  const packs = [];
  for (const p of plan) {
    const text = packText(p.c, p.c, meta.title);
    const oldText = existsSync(p.oldPack) ? await readFile(p.oldPack, 'utf8') : null;
    if (oldText === text && p.oldPack === p.newPack) continue; // nothing changes for this clip
    packs.push({ p, text, oldText });
  }
  let archive = null;
  if (packs.some((x) => x.oldText !== null)) {
    let n = 1;
    while (existsSync(path.join(jobDir, 'job info', 'old titles', String(n)))) n++;
    archive = path.join(jobDir, 'job info', 'old titles', String(n));
    await mkdir(archive, { recursive: true });
  }
  for (const { p, text, oldText } of packs) {
    if (oldText !== null) {
      if (p.oldPack !== p.newPack) await rename(p.oldPack, path.join(archive, path.basename(p.oldPack)));
      else await writeFile(path.join(archive, path.basename(p.oldPack)), oldText);
    }
    await writeFile(p.newPack, text);
  }
  if (archive) await writeFile(path.join(archive, 'README.txt'), `These text pack${plural(packs.length)} were replaced on ${new Date().toLocaleString('en-GB')} when the titles of this job were changed.\nThey are kept only so that nothing is lost (old titles, hook titles, descriptions and tags).\n`);

  // 4. the combined files, the record and the log
  const block = (c) => `${'='.repeat(70)}\n${path.basename(c.file)}\n${'='.repeat(70)}\n${packText(c, c, meta.title)}`;
  await writeFile(path.join(packDir, 'ALL CLIPS.txt'), `${clips.length} clip${plural(clips.length)} from: ${meta.title}\n\n` + clips.map(block).join('\n'));
  await writeFile(path.join(packDir, 'upload pack.csv'), packCsv(clips.map((c) => ({ ...c, file: path.basename(c.file), videoTitle: meta.title }))));
  await writeJson(metaFileOf(jobDir), { ...meta, clips });
  await writeFile(path.join(jobDir, 'job info', 'log.txt'), `\n${logLine(renamed.length)}\n`, { flag: 'a' });
  return { renamed: renamed.length, changes: packs.map(({ p }) => ({ from: p.oldName, to: p.newName, title: p.c.title })) };
}
