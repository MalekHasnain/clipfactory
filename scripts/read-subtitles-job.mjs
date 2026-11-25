// Read the on-screen subtitles of an EXISTING job's clips (from its saved video) and keep them
// with each clip — in the job record and in its text pack ("On-screen subtitles") — so that a
// title can be checked against the exact words. scripts/retitle-job.mjs uses them by itself.
// Titles and clip files are not changed. Old text packs are kept in "job info/old titles/".
//
// Usage: node scripts/read-subtitles-job.mjs "<job folder>"
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readSubtitles } from '../lib/subtitles.mjs';
import { nowLocal, fmtTime } from '../lib/tools.mjs';
import { readJob, applyTitles, metaFileOf } from './job-titles.mjs';

const [jobDir] = process.argv.slice(2);
const usage = 'Usage: node scripts/read-subtitles-job.mjs "<job folder>"';
if (!jobDir || !existsSync(metaFileOf(jobDir))) { console.error(usage); process.exit(1); }
let job;
try { job = await readJob(jobDir); } catch (e) { console.error(`${e.message} Nothing was changed.`); process.exit(1); }
const { meta, resumed } = job;
if (resumed) console.log('An interrupted title change of this job was finished first (nothing was lost).');
if (!Array.isArray(meta.clips) || !meta.clips.length) { console.log('This job has no clips. Nothing to do.'); process.exit(0); }
// the video to read from: the job's own saved download, or the local file the job was made from
const source = meta.download?.file ? path.join(jobDir, meta.download.file) : meta.source === 'local' ? meta.url : null;
if (!source || !existsSync(source)) { console.error('This job has no saved video to read the subtitles from. Nothing was changed.'); process.exit(1); }

console.log(`Reading the on-screen subtitles of ${meta.clips.length} clip${meta.clips.length === 1 ? '' : 's'} of "${meta.title}"…`);
const work = await mkdtemp(path.join(tmpdir(), 'cf-subtitles-'));
let subtitles;
try {
  subtitles = await readSubtitles({ sourceFile: source, clips: meta.clips, work, language: meta.language || 'en', log: (m) => console.log(`  ${m}`) });
} finally { await rm(work, { recursive: true, force: true }); }
// what was read now, or — when this reading found nothing for a clip — what an earlier reading kept with it
const clips = meta.clips.map((c, i) => ({ ...c, subtitles: subtitles[i]?.text || c.subtitles || '' }));
const withText = clips.filter((c) => c.subtitles).length;
if (!withText) { console.log('Nothing to keep: this video has no on-screen subtitles. Nothing was changed.'); process.exit(0); }
try {
  await applyTitles(jobDir, meta, clips, { logLine: () => `===== ${nowLocal()}: on-screen subtitles read for ${withText} of ${clips.length} clip${clips.length === 1 ? '' : 's'} and kept with them =====` });
} catch (e) { console.error(e.message); process.exit(1); }
console.log(`Done: subtitles kept with ${withText} of ${clips.length} clip${clips.length === 1 ? '' : 's'} (record and text packs).`);
for (const [i, c] of clips.entries()) {
  console.log(`\n${i + 1}. ${c.title}`);
  if (subtitles[i]) for (const l of subtitles[i].lines) console.log(`     [${fmtTime(l.start)}] ${l.text}`);
  else console.log(c.subtitles ? '     (nothing read this time; what an earlier reading kept stays)' : '     (no on-screen subtitles found in this clip)');
}
