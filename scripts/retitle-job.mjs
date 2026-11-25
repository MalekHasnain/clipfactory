// Ask the AI again for the title, hook titles, description and tags of some or all clips of an
// EXISTING job — for a clip whose title came out wrong or is only the clip's own words.
// The new title is the file name (the clip file is renamed); the text pack, ALL CLIPS.txt,
// upload pack.csv and the job record follow. A clip for which the AI again writes nothing
// usable keeps its present title. Nothing is changed before every check has passed; the old
// text packs are kept in "job info/old titles/". A run that is interrupted is finished by the
// next start of this script or of refit-job-titles.mjs (no clip is ever lost).
//
// Usage: node scripts/retitle-job.mjs "<job folder>" [--only <numbers>] [--facts "<text>"] [--dry-run | --apply]
//   numbers = the clips as the job lists them, e.g. --only 3,9   (without --only: every clip)
//   --facts   = what a person checked in the clip itself (for ONE clip, with --only): for example
//               the on-screen subtitles when the transcript misheard them. It is kept with the
//               clip ("What the picture shows" in its text pack), so later asks use it too.
//   --dry-run = ask for the new titles and show them, rename nothing. The proposal is saved.
//   --apply   = apply exactly the saved proposal of the last dry run (the AI is not asked again,
//               so what was shown is what is applied).
import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { askLLM } from '../lib/llm.mjs';
import { writeTitles } from '../lib/titleWriter.mjs';
import { nowLocal } from '../lib/tools.mjs';
import { writeJson } from '../lib/storage.mjs';
import { readJob, applyTitles, metaFileOf } from './job-titles.mjs';

const usage = 'Usage: node scripts/retitle-job.mjs "<job folder>" [--only <numbers>] [--facts "<text>"] [--dry-run | --apply]';
const usageError = (message) => { console.error(`${message} Nothing was changed.\n${usage}`); process.exit(1); };
const args = (() => {
  try { return parseArgs({ args: process.argv.slice(2), allowPositionals: true, strict: true, options: { only: { type: 'string' }, 'dry-run': { type: 'boolean', default: false }, apply: { type: 'boolean', default: false }, facts: { type: 'string' } } }); } catch { return null; }
})();
const jobDir = args?.positionals[0];
if (!jobDir || !existsSync(metaFileOf(jobDir))) { console.error(usage); process.exit(1); }
const { values } = args;
const proposalFile = path.join(jobDir, 'job info', 'proposed titles.json');
const plural = (n) => (n === 1 ? '' : 's');

// --apply: exactly the titles that the last dry run showed
if (values.apply) {
  if (values['dry-run'] || values.only || values.facts) usageError('--apply cannot be combined with --dry-run, --only or --facts.');
  let saved;
  try { saved = await readJob(jobDir); } catch (e) { usageError(e.message); }
  if (saved.resumed) console.log('An interrupted title change of this job was finished first (nothing was lost).');
  const { meta } = saved;
  if (!Array.isArray(meta.clips) || !meta.clips.length) { console.log('This job has no clips. Nothing to do.'); process.exit(0); }
  if (!existsSync(proposalFile)) usageError('There is no saved proposal for this job — run with --dry-run first.');
  const proposal = JSON.parse(await readFile(proposalFile, 'utf8'));
  if (JSON.stringify(proposal.before) !== JSON.stringify(meta.clips)) usageError('This job changed since the proposal was made — run with --dry-run again.'); // whole clip records, not only the titles
  let result;
  try { result = await applyTitles(jobDir, meta, proposal.clips, { logLine: () => proposal.logLine }); } catch (e) { console.error(e.message); process.exit(1); }
  for (const ch of proposal.changes) console.log(`  clip ${ch.n}: "${ch.from}"  →  "${ch.to}"`);
  console.log(`Done: ${result.renamed} clip${plural(result.renamed)} renamed — the proposal of the dry run, applied as shown.`);
  process.exit(0);
}

let job;
try { job = await readJob(jobDir); } catch (e) { console.error(`${e.message} Nothing was changed.`); process.exit(1); }
const { meta, keywords, resumed } = job;
if (resumed) console.log('An interrupted title change of this job was finished first (nothing was lost).');
if (!Array.isArray(meta.clips) || !meta.clips.length) { console.log('This job has no clips. Nothing to do.'); process.exit(0); }

// which clips: the numbers given (as the job lists them), or all
const all = new Set(meta.clips.map((_, i) => i + 1));
const chosen = new Set(values.only ? values.only.split(',').map((s) => Number(s.trim())) : all);
for (const n of chosen) if (!Number.isInteger(n) || !all.has(n)) usageError(`--only takes clip numbers from 1 to ${meta.clips.length} (this job has ${meta.clips.length} clip${plural(meta.clips.length)}).`);
const targets = meta.clips.map((c, i) => ({ c, n: i + 1 })).filter(({ n }) => chosen.has(n));
const kept = meta.clips.filter((_, i) => !chosen.has(i + 1));
// checked facts are kept as part of what the picture shows
const facts = String(values.facts || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
if (facts && chosen.size !== 1) usageError('--facts describes one clip: give it together with --only and exactly one clip number.');
const visualOf = (c) => [c.visual, facts ? `Checked against the clip itself: ${facts}` : ''].filter(Boolean).join(' ') || null;

console.log(`Asking the AI for new titles for ${targets.length} of ${meta.clips.length} clip${plural(meta.clips.length)} of "${meta.title}"…`);
const items = await writeTitles({
  videoTitle: meta.topic || meta.title, keywords,
  clips: targets.map(({ c }) => ({ start: c.start, end: c.end, text: c.said, visual: visualOf(c), subtitles: c.subtitles || null })),
  llm: askLLM, log: (m) => console.log(`  ${m}`),
  used: kept.flatMap((c) => [c.title, ...(c.altTitles || [])]), // the titles and hook titles of the other clips stay taken
});

let next = meta.clips;
const changes = [];
targets.forEach(({ c, n }, k) => {
  const t = items[k];
  if (t.fallback || t.untitled) { console.log(`  clip ${n}: the AI again wrote no usable title — its present title is kept: "${c.title}"`); return; }
  if (t.title === c.title) { console.log(`  clip ${n}: the new title is the same — "${c.title}"`); }
  changes.push({ n, from: c.title, to: t.title });
  next = next.map((x, i) => (i === n - 1 ? { ...x, title: t.title, fileStem: t.title, file: path.join('clips', `${t.title}.mp4`), altTitles: t.altTitles, description: t.description, tags: t.tags, hashtags: t.hashtags, untitled: false, fallback: false, visual: visualOf(x) } : x));
});

if (!changes.length) { console.log('Nothing to change.'); process.exit(0); }
for (const ch of changes) console.log(`  clip ${ch.n}: "${ch.from}"  →  "${ch.to}"`);
const logLine = `===== ${nowLocal()}: the AI wrote new titles for ${changes.length} clip${plural(changes.length)} (${changes.map((ch) => `#${ch.n}: "${ch.from}" → "${ch.to}"`).join('; ')}) =====`;
if (values['dry-run']) {
  await writeJson(proposalFile, { made: new Date().toISOString(), before: meta.clips, changes, clips: next, logLine });
  console.log('Dry run: nothing was renamed. This proposal is saved — apply exactly these titles with:  --apply');
  process.exit(0);
}

let result;
try {
  result = await applyTitles(jobDir, meta, next, { logLine: () => logLine });
} catch (e) { console.error(e.message); process.exit(1); }
console.log(`Done: ${result.renamed} clip${plural(result.renamed)} renamed; titles, text packs and the job record are in line again.`);
