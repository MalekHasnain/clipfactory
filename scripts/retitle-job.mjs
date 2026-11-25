// Ask the AI again for the title, hook titles, description and tags of some or all clips of an
// EXISTING job — for a clip whose title came out wrong or is only the clip's own words.
// The new title is the file name (the clip file is renamed); the text pack, ALL CLIPS.txt,
// upload pack.csv and the job record follow. A clip for which the AI again writes nothing
// usable keeps its present title. Nothing is changed before every check has passed; the old
// text packs are kept in "job info/old titles/".
//
// Usage: node scripts/retitle-job.mjs "<job folder>" [--only <numbers>] [--dry-run] [--facts "<text>"]
//   numbers = the clips as the job lists them, e.g. --only 3,9   (without --only: every clip)
//   --dry-run = ask for the new titles and show them, rename nothing
//   --facts   = what a person checked in the clip itself (for ONE clip, with --only): for example
//               the on-screen subtitles when the transcript misheard them. It is kept with the
//               clip ("What the picture shows" in its text pack), so later asks use it too.
import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { askLLM } from '../lib/llm.mjs';
import { writeTitles } from '../lib/titleWriter.mjs';
import { nowLocal } from '../lib/tools.mjs';
import { readJob, applyTitles, metaFileOf } from './job-titles.mjs';

const usage = 'Usage: node scripts/retitle-job.mjs "<job folder>" [--only <numbers>] [--dry-run] [--facts "<text>"]';
const args = (() => {
  try { return parseArgs({ args: process.argv.slice(2), allowPositionals: true, strict: true, options: { only: { type: 'string' }, 'dry-run': { type: 'boolean', default: false }, facts: { type: 'string' } } }); } catch { return null; }
})();
const jobDir = args?.positionals[0];
if (!jobDir || !existsSync(metaFileOf(jobDir))) { console.error(usage); process.exit(1); }
const { values } = args;
let job;
try { job = await readJob(jobDir); } catch (e) { console.error(`${e.message} Nothing was changed.`); process.exit(1); }
const { meta, keywords } = job;
if (!Array.isArray(meta.clips) || !meta.clips.length) { console.log('This job has no clips. Nothing to do.'); process.exit(0); }
const plural = (n) => (n === 1 ? '' : 's');

// which clips: the numbers given (as the job lists them), or all
const all = new Set(meta.clips.map((_, i) => i + 1));
const chosen = new Set(values.only ? values.only.split(',').map((s) => Number(s.trim())) : all);
for (const n of chosen) if (!Number.isInteger(n) || !all.has(n)) { console.error(`--only takes clip numbers from 1 to ${meta.clips.length} (this job has ${meta.clips.length} clip${plural(meta.clips.length)}). Nothing was changed.\n${usage}`); process.exit(1); }
const facts = String(values.facts || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
if (facts && chosen.size !== 1) { console.error(`--facts describes one clip: give it together with --only and exactly one clip number. Nothing was changed.\n${usage}`); process.exit(1); }
const targets = meta.clips.map((c, i) => ({ c, n: i + 1 })).filter(({ n }) => chosen.has(n));
// checked facts are kept as part of what the picture shows
const visualOf = (c) => [c.visual, facts ? `Checked against the clip itself: ${facts}` : ''].filter(Boolean).join(' ') || null;
const kept = meta.clips.filter((_, i) => !chosen.has(i + 1));

console.log(`Asking the AI for new titles for ${targets.length} of ${meta.clips.length} clip${plural(meta.clips.length)} of "${meta.title}"…`);
const items = await writeTitles({
  videoTitle: meta.topic || meta.title, keywords,
  clips: targets.map(({ c }) => ({ start: c.start, end: c.end, text: c.said, visual: visualOf(c) })),
  llm: askLLM, log: (m) => console.log(`  ${m}`),
  used: kept.map((c) => c.title), // the titles of the other clips stay taken
});

let next = meta.clips;
const changes = [];
targets.forEach(({ c, n }, k) => {
  const t = items[k];
  if (t.fallback || t.untitled) { console.log(`  clip ${n}: the AI again wrote no usable title — its present title is kept: "${c.title}"`); return; }
  if (t.title === c.title) { console.log(`  clip ${n}: the new title is the same — "${c.title}"`); }
  changes.push({ n, from: c.title, to: t.title });
  next = next.map((x, i) => (i === n - 1 ? { ...x, title: t.title, fileStem: t.fileStem, file: path.join('clips', `${t.fileStem}.mp4`), altTitles: t.altTitles, description: t.description, tags: t.tags, hashtags: t.hashtags, untitled: false, fallback: false, visual: visualOf(x) } : x));
});

if (!changes.length) { console.log('Nothing to change.'); process.exit(0); }
for (const ch of changes) console.log(`  clip ${ch.n}: "${ch.from}"  →  "${ch.to}"`);
if (values['dry-run']) { console.log('Dry run: nothing was renamed.'); process.exit(0); }

let result;
try {
  result = await applyTitles(jobDir, meta, next, { logLine: () => `===== ${nowLocal()}: the AI wrote new titles for ${changes.length} clip${plural(changes.length)} (${changes.map((ch) => `#${ch.n}: "${ch.from}" → "${ch.to}"`).join('; ')}) =====` });
} catch (e) { console.error(e.message); process.exit(1); }
console.log(`Done: ${result.renamed} clip${plural(result.renamed)} renamed; titles, text packs and the job record are in line again.`);
