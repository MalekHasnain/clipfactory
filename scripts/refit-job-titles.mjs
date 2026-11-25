// Bring the clips of an EXISTING job in line with the current title rules (the app applies
// them to new jobs by itself). Use it after the title rules changed.
// It renames clip files and their text packs, rewrites ALL CLIPS.txt, upload pack.csv and the
// job record. Titles and hook titles already matching the rules are left as they are.
// Usage: node scripts/refit-job-titles.mjs "<job folder>"
import { readdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { shapeTitle, ensureKeyword, uniqueTitle, cleanTags, hashtagsFor, isUsed, fileStem, ALT_TITLES, TITLE_RULES } from '../lib/titles.mjs';
import { packText, packCsv } from '../lib/packs.mjs';
import { writeJson } from '../lib/storage.mjs';

const [jobDir] = process.argv.slice(2);
const usage = 'Usage: node scripts/refit-job-titles.mjs "<job folder>"';
const metaFile = path.join(jobDir || '', 'job info', 'job.json');
if (!jobDir || !existsSync(metaFile)) { console.error(usage); process.exit(1); }
const meta = JSON.parse(await readFile(metaFile, 'utf8'));
if (!Array.isArray(meta.clips) || !meta.clips.length) { console.log('This job has no clips. Nothing to do.'); process.exit(0); }

// The keywords the job was made with: in the record, or (older jobs) in its log line
// 'Main keyword: "…" — also: a, b, c.'
let keywords = meta.keywords;
if (!keywords) {
  const log = await readFile(path.join(jobDir, 'job info', 'log.txt'), 'utf8').catch(() => '');
  const m = log.match(/Main keyword: "([^"]+)"(?: — also: ([^.]+(?:\.[^,\s]+)*))?\.?\n/);
  if (!m) { console.error('Cannot find which keyword this job was made with (neither in job.json nor in log.txt). Nothing was changed.'); process.exit(1); }
  keywords = { main: m[1], focus: m[2] ? m[2].split(/,\s*/).filter(Boolean) : [] };
}
const main = keywords.main || '';
const seen = new Set();
const clips = [];
let changed = 0;
for (const c of meta.clips) {
  const oldFile = path.join(jobDir, c.file);
  if (!existsSync(oldFile)) { console.error(`Missing clip file: ${c.file} — stopped. Nothing else was changed.`); process.exit(1); }
  const title = uniqueTitle(shapeTitle(c.title, main), seen);
  const alts = [];
  for (const a of c.altTitles || []) {
    const alt = ensureKeyword(a, main);
    if (isUsed(alt, seen)) continue;
    alts.push(uniqueTitle(alt, seen));
    if (alts.length >= ALT_TITLES) break;
  }
  const next = {
    ...c, title, altTitles: alts,
    file: path.join('clips', `${fileStem(title)}.mp4`),
    tags: cleanTags([main.toLowerCase(), ...(c.tags || []), ...(keywords.focus || []).map((k) => k.toLowerCase())].filter(Boolean)),
    hashtags: hashtagsFor(keywords),
  };
  if (title.length > TITLE_RULES.max || title.length < Math.min(TITLE_RULES.min, c.title.length)) { console.error(`Title "${title}" would break the length rule — stopped. Nothing else was changed.`); process.exit(1); }
  if (next.file !== c.file) {
    const newFile = path.join(jobDir, next.file);
    if (existsSync(newFile)) { console.error(`A clip named "${path.basename(newFile)}" already exists — stopped.`); process.exit(1); }
    await rename(oldFile, newFile);
    const oldPack = path.join(jobDir, 'upload pack', `${path.basename(c.file, '.mp4')}.txt`);
    if (existsSync(oldPack)) await rename(oldPack, path.join(jobDir, 'upload pack', `${path.basename(next.file, '.mp4')}.txt`));
  }
  await writeFile(path.join(jobDir, 'upload pack', `${path.basename(next.file, '.mp4')}.txt`), packText(next, next, meta.title));
  if (title !== c.title || next.file !== c.file) changed++;
  clips.push(next);
}
const block = (c) => `${'='.repeat(70)}\n${path.basename(c.file)}\n${'='.repeat(70)}\n${packText(c, c, meta.title)}`;
await writeFile(path.join(jobDir, 'upload pack', 'ALL CLIPS.txt'), `${clips.length} clip${clips.length === 1 ? '' : 's'} from: ${meta.title}\n\n` + clips.map(block).join('\n'));
await writeFile(path.join(jobDir, 'upload pack', 'upload pack.csv'), packCsv(clips.map((c) => ({ ...c, file: path.basename(c.file), videoTitle: meta.title }))));
await writeJson(metaFile, { ...meta, keywords, clips });
await writeFile(path.join(jobDir, 'job info', 'log.txt'), `\n===== ${new Date().toISOString()}: titles brought in line with the current title rules (${changed} of ${clips.length} clips renamed) =====\n`, { flag: 'a' });
for (const f of await readdir(path.join(jobDir, 'clips'))) if (/\.tmp\.mp4$/i.test(f)) await rm(path.join(jobDir, 'clips', f), { force: true });
console.log(`Done: ${changed} of ${clips.length} clip${clips.length === 1 ? '' : 's'} renamed; keyword "${main}".`);
for (const c of clips) console.log(`  ${c.title}`);
