// Re-cut the clips of an EXISTING job from its saved video, in a clip format chosen now —
// for example to turn wide clips into vertical Shorts.
//
// Usage: node scripts/recut-job-clips.mjs "<job folder>" --layout fill|blur|landscape
//          [--source "<video file>"] [--quality 720|1080|1440|2160] [--into "<sub-folder>"]
//   without --into: the clips in "clips/" are replaced; the old ones are archived in "job info/replaced clips/"
//   with --into   : the new clips go to that sub-folder and "clips/" stays as it is
// Titles (= file names), times, text packs and everything else in the record are kept.
import { parseArgs } from 'node:util';
import { readdir, readFile, rename, rm, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { cutLocal, probeFile, LAYOUTS, DEFAULT_LAYOUT, DEFAULT_QUALITY, QUALITIES, outputSize, mbOf } from '../lib/video.mjs';
import { fmtTime, nowLocal } from '../lib/tools.mjs';
import { writeJson, SUBFOLDERS } from '../lib/storage.mjs';

const usage = 'Usage: node scripts/recut-job-clips.mjs "<job folder>" --layout fill|blur|landscape [--source "<video file>"] [--quality 720|1080|1440|2160] [--into "<sub-folder>"]';
const { values, positionals } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, strict: true, options: { layout: { type: 'string' }, source: { type: 'string' }, quality: { type: 'string' }, into: { type: 'string' } } });
const jobDir = positionals[0];
const metaFile = path.join(jobDir || '', 'job info', 'job.json');
if (!jobDir || !existsSync(metaFile)) { console.error(usage); process.exit(1); }
const layout = values.layout || DEFAULT_LAYOUT;
const quality = values.quality ? Number(values.quality) : null;
if (!LAYOUTS.includes(layout) || (values.quality && !QUALITIES.includes(quality))) { console.error(usage); process.exit(1); }
const log = (m) => console.log(m);
const fail = (message) => { console.error(message + ' Nothing was changed.'); process.exit(1); };

// What --into may be: one new folder name directly inside the job folder. Not "clips" (the new
// files would silently overwrite the real clips), not one of the job's own folders, and nothing
// with a path in it (that could reach outside the job folder).
const into = values.into ? values.into.trim() : '';
const lowerName = into.toLowerCase();
if (into && (into.length > 80 || /[\\/\u0000-\u001f]/.test(into) || /^\.+/.test(into) || SUBFOLDERS.includes(lowerName))) {
  fail('--into must be a plain new sub-folder name inside the job folder (for example "clips - blurred background") — not "clips", not a job folder such as "job info", not a path.');
}
const meta = JSON.parse(await readFile(metaFile, 'utf8'));
const clips = (meta.clips || []).filter((c) => c && c.file);
if (!clips.length) { console.log('This job has no clips. Nothing to do.'); process.exit(0); }
// a folder that already holds another version of these clips must not be reused: that version would be overwritten and the record would point at the wrong one
const taken = into ? Object.entries(meta.extraLayouts || {}).find(([, v]) => String(v?.folder || '').toLowerCase() === lowerName) : null;
if (taken && taken[0] !== layout) fail(`"${into}" already holds the "${taken[0]}" version of these clips — choose another folder name for the "${layout}" version.`);

// the video to cut from: the one given, the job's own saved download, or the local file the job was made from
const source = values.source
  || (meta.download?.file ? path.join(jobDir, meta.download.file) : null)
  || (meta.source === 'local' ? meta.url : null);
if (!source || !existsSync(source)) { console.error('Cannot find a video to cut from: this job has no saved download. Give one with --source "<video file>". Nothing was changed.'); process.exit(1); }
const usedQuality = quality || meta.quality || DEFAULT_QUALITY;
const dims = await probeFile(source);
const size = outputSize(layout, dims, usedQuality);
const replacing = !into;
const target = replacing ? path.join(jobDir, 'clips') : path.join(jobDir, into);
const staging = path.join(jobDir, '.recut-in-progress');

log(`Re-cutting ${clips.length} clip${clips.length === 1 ? '' : 's'} from: ${path.basename(source)} (${dims.width}×${dims.height})`);
log(`Format "${layout}" → ${size.width}×${size.height} → ${replacing ? 'clips/ (replacing the clips there)' : `"${into}/"`}`);
await rm(staging, { recursive: true, force: true });
await mkdir(staging, { recursive: true });
try {
  for (const c of clips) {
    log(`  ${c.title} [${fmtTime(c.start)}–${fmtTime(c.end)}]`);
    await cutLocal({ quality: usedQuality, layout }, source, dims, { start: c.start, end: c.end }, path.join(staging, path.basename(c.file)));
  }
} catch (e) {
  await rm(staging, { recursive: true, force: true });
  fail(`Could not cut a clip: ${String(e.message).slice(0, 200)}`);
}

// every clip was made: only now is anything in the job touched
const made = [];
if (replacing) {
  const clipsDir = path.join(jobDir, 'clips');
  const old = (await readdir(clipsDir).catch(() => [])).filter((f) => f.endsWith('.mp4'));
  if (old.length) {
    let n = 1;
    while (existsSync(path.join(jobDir, 'job info', 'replaced clips', String(n)))) n++;
    const archive = path.join(jobDir, 'job info', 'replaced clips', String(n));
    await mkdir(archive, { recursive: true });
    for (const f of old) await rename(path.join(clipsDir, f), path.join(archive, f));
    const oldSize = meta.clips?.[0]?.width ? `${meta.clips[0].width}×${meta.clips[0].height}` : 'earlier';
    await writeFile(path.join(archive, 'README.txt'), `These ${old.length} clip${old.length === 1 ? ' was' : 's were'} replaced on ${nowLocal().slice(0, 16)} by the "${layout}" version in the clips folder.\nThey are kept only so that nothing is lost (they were: ${meta.layout || oldSize}).\n`);
  }
}
await mkdir(target, { recursive: true });
for (const c of clips) {
  const name = path.basename(c.file);
  await rename(path.join(staging, name), path.join(target, name));
  const p = await probeFile(path.join(target, name));
  made.push({ clip: c, width: p.width, height: p.height, seconds: Math.round(p.duration) });
}
await rm(staging, { recursive: true, force: true });

const line = `===== ${nowLocal()}  the ${clips.length} clips were re-cut in the format "${layout}" (${size.width}×${size.height})${values.source ? ` from "${path.basename(source)}"` : ''}${replacing ? '' : ` into "${into}/"`} =====`;
if (replacing) {
  meta.clips = meta.clips.map((c) => {
    const m = made.find((x) => x.clip === c);
    return m ? { ...c, layout, width: m.width, height: m.height } : c;
  });
  meta.layout = layout;
  if (values.source) meta.download = { file: path.relative(jobDir, source), sizeMB: await mbOf(source), reusedFrom: 'given for re-cutting' };
} else {
  meta.extraLayouts = { ...(meta.extraLayouts || {}), [layout]: { folder: into, width: size.width, height: size.height, clips: clips.length } };
}
await writeJson(metaFile, meta);
await writeFile(path.join(jobDir, 'job info', 'log.txt'), `\n${line}\n`, { flag: 'a' });
log(`Done: ${made.length} clips, ${made.every((m) => m.width === size.width && m.height === size.height) ? `all ${size.width}×${size.height}` : 'WARNING: not all have the expected size'}.`);
for (const m of made) log(`  ${m.width}×${m.height} ${m.seconds}s  ${path.basename(m.clip.file)}`);
