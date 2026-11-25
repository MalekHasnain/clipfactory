// Bring the clips of an EXISTING job in line with the current title rules (the app applies
// them to new jobs by itself). Use it after the title rules changed.
// It renames clip files and their text packs, rewrites ALL CLIPS.txt, upload pack.csv and the
// job record. Titles and hook titles already matching the rules are left as they are.
// Every clip is checked before the first file is renamed, so nothing is ever left half changed;
// a run that is interrupted is finished by the next start of this script or of retitle-job.mjs.
// The old text packs are kept in "job info/old titles/".
// Usage: node scripts/refit-job-titles.mjs "<job folder>"
import { existsSync } from 'node:fs';
import path from 'node:path';
import { shapeTitle, ensureKeyword, uniqueTitle, cleanTags, hashtagsFor, isUsed, fileStem, ALT_TITLES, TITLE_RULES } from '../lib/titles.mjs';
import { nowLocal } from '../lib/tools.mjs';
import { readJob, applyTitles, metaFileOf } from './job-titles.mjs';

const [jobDir] = process.argv.slice(2);
const usage = 'Usage: node scripts/refit-job-titles.mjs "<job folder>"';
if (!jobDir || !existsSync(metaFileOf(jobDir))) { console.error(usage); process.exit(1); }
let job;
try { job = await readJob(jobDir); } catch (e) { console.error(`${e.message} Nothing was changed.`); process.exit(1); }
const { meta, keywords, resumed } = job;
if (resumed) console.log('An interrupted title change of this job was finished first (nothing was lost).');
if (!Array.isArray(meta.clips) || !meta.clips.length) { console.log('This job has no clips. Nothing to do.'); process.exit(0); }

const main = keywords.main || '';
const seen = new Set();
const clips = meta.clips.map((c) => {
  // the one shape — and the title is exactly the file name
  const title = uniqueTitle(fileStem(shapeTitle(c.title, main)), seen);
  const alts = [];
  for (const a of c.altTitles || []) {
    const alt = ensureKeyword(a, main);
    if (isUsed(alt, seen)) continue;
    alts.push(uniqueTitle(alt, seen));
    if (alts.length >= ALT_TITLES) break;
  }
  return {
    ...c, title, altTitles: alts,
    file: path.join('clips', `${fileStem(title)}.mp4`),
    tags: cleanTags([main.toLowerCase(), ...(c.tags || []), ...(keywords.focus || []).map((k) => k.toLowerCase())].filter(Boolean)),
    hashtags: hashtagsFor(keywords),
  };
});
const wrong = clips.find((c, i) => c.title.length > TITLE_RULES.max || c.title.length < Math.min(TITLE_RULES.min, meta.clips[i].title.length));
if (wrong) { console.error(`Title "${wrong.title}" would break the length rule — stopped. Nothing was changed.`); process.exit(1); }

let result;
try {
  result = await applyTitles(jobDir, meta, clips, { logLine: (n) => `===== ${nowLocal()}: titles brought in line with the current title rules (${n} of ${clips.length} clips renamed) =====` });
} catch (e) { console.error(e.message); process.exit(1); }
console.log(`Done: ${result.renamed} of ${clips.length} clip${clips.length === 1 ? '' : 's'} renamed; keyword "${main}".`);
for (const c of clips) console.log(`  ${c.title}`);
