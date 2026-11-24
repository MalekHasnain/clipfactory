// Move the clips of a job made with the OLD layout (exports/<id>-<slug>/) into the new job folder
// that replaces it, so nothing from the first run is lost.
// Usage: node scripts/keep-old-clips.mjs "<old exports folder>" "<new job folder>"
import { readdir, mkdir, rename, readFile, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const [oldDir, jobDir] = process.argv.slice(2);
if (!oldDir || !jobDir || !existsSync(oldDir) || !existsSync(jobDir)) {
  console.error('Usage: node scripts/keep-old-clips.mjs "<old exports folder>" "<new job folder>"');
  process.exit(1);
}
const metaFile = path.join(jobDir, 'job info', 'job.json');
const meta = JSON.parse(await readFile(metaFile, 'utf8'));
if (meta.firstRun) { console.log('The first-run clips are already kept here. Nothing to do.'); process.exit(0); }

const target = path.join(jobDir, 'job info', 'first run clips');
await mkdir(target, { recursive: true });
const clips = (await readdir(oldDir)).filter((f) => /\.mp4$/i.test(f)).sort();
for (const f of clips) await rename(path.join(oldDir, f), path.join(target, f));
await writeFile(path.join(target, 'README.txt'),
  `These ${clips.length} clip${clips.length === 1 ? 's' : ''} come from the first run of this video, made with the earlier\n` +
  'version of the app (before 2026-11-25). That version could not yet tell real speech from invented\n' +
  'text, so most of these clips were chosen from parts of the video where nobody speaks.\n' +
  'They are kept only so that nothing is lost. The clips in the "clips" folder of this job replace them.\n');

const now = new Date().toISOString();
await writeFile(metaFile, JSON.stringify({
  ...meta,
  firstRun: { keptOn: now, movedFrom: oldDir, clips: clips.map((f) => path.join('job info', 'first run clips', f)) },
}, null, 2));
await writeFile(path.join(jobDir, 'job info', 'log.txt'),
  `\n===== ${now}: the ${clips.length} clips of the first run (old layout) were moved into "job info/first run clips" =====\n`, { flag: 'a' });
if (!(await readdir(oldDir)).length) await rm(oldDir, { recursive: true, force: true }); // only the now-empty old folder
console.log(`Moved ${clips.length} clip${clips.length === 1 ? '' : 's'} into: ${target}`);
