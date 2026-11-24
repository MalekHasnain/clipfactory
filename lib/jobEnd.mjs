// What happens at the end of a job, and when the app starts again after it was closed:
// the job record, keeping or removing the job folder, and clearing leftovers.
import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { WORK_DIR, DATA_DIR } from './config.mjs';
import { nowLocal } from './tools.mjs';
import { padNumber, listJobs, readJson, writeJson, writeText, appendText, isClipFile } from './storage.mjs';

export const metaOf = (j) => { const { log, phase, ...rest } = j; return rest; };
export const saveMeta = (j) => writeJson(path.join(j.folder, 'job info', 'job.json'), metaOf(j));

const namesOf = async (dir) => { try { return await readdir(dir); } catch { return []; } };
const isDownload = (f) => /\.mp4$/i.test(f) && !/\.tmp$/i.test(f);

// After a job: save its record and log, then remove what is not worth keeping.
export async function tidyUp(j, { ok, work, log }) {
  try {
    if (j.folder) {
      await writeText(path.join(j.folder, 'job info', 'log.txt'), `${j.log.join('\n')}\n`);
      await saveMeta(j);
      if (!ok) {
        // keep the folder while something valuable is inside (clips, or the downloaded video)
        const clips = (await namesOf(path.join(j.folder, 'clips'))).filter(isClipFile).length;
        const videos = (await namesOf(path.join(j.folder, 'downloads'))).filter(isDownload).length;
        if (!clips && !videos) {
          await rm(j.folder, { recursive: true, force: true });
          j.folder = null;
          log('The empty job folder was removed.');
        }
      }
    }
    if (!ok) await appendText(path.join(DATA_DIR, 'failed jobs log.txt'), `\n===== Job ${padNumber(j.number)} — ${j.title} — ${nowLocal()} =====\n${j.log.join('\n')}\n`);
  } catch (e) {
    log(`Could not save the job record: ${String(e.message).slice(0, 120)}`);
  }
  try {
    // A finished job has no temp files left. An unfinished one keeps them while a big
    // (hard-won) download is inside; small leftovers are removed.
    if (ok || !(await hasBigFile(work))) await rm(work, { recursive: true, force: true });
    else log(`Kept the unfinished download in ${work} so it can be checked.`);
  } catch { /* temp files are safe to leave behind */ }
}

export async function hasBigFile(dir, limit = 200 * 1048576) {
  const walk = async (d, depth) => {
    let names = [];
    try { names = await readdir(d, { withFileTypes: true }); } catch { return false; }
    for (const e of names) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 3 && (await walk(p, depth + 1))) return true; }
      else if ((await stat(p).catch(() => ({ size: 0 }))).size >= limit) return true;
    }
    return false;
  };
  return walk(dir, 0);
}

// Big unfinished downloads in the temp folder are the app's own leftovers: they are removed
// two weeks after they were made (small ones always go at the next start).
export const TEMP_KEEP_DAYS = 14;

// When the app starts:
// - a half-written clip is no clip and is removed;
// - a job that was running when the app was closed is marked as interrupted — kept when it
//   holds clips or the downloaded video (the record then points at that video, so the next run
//   reuses it instead of downloading again), removed when it is empty;
// - small temp leftovers are cleared, old big ones too.
// Only call this once the app owns its port (a second copy of the app must never run it).
export async function recoverAfterRestart({ now = Date.now() } = {}) {
  for (const job of await listJobs()) {
    const clipsDir = path.join(job.path, 'clips');
    for (const f of await namesOf(clipsDir)) if (/\.tmp\.mp4$/i.test(f)) await rm(path.join(clipsDir, f), { force: true }).catch(() => {});

    if (job.status !== 'running') continue;
    const dir = path.join(job.path, 'job info');
    const meta = await readJson(path.join(dir, 'job.json'));
    const clips = (await namesOf(clipsDir)).filter(isClipFile);
    const videos = (await namesOf(path.join(job.path, 'downloads'))).filter(isDownload);
    if (!clips.length && !videos.length) { await rm(job.path, { recursive: true, force: true }).catch(() => {}); continue; }

    const message = videos.length
      ? 'FAILED: the app was closed before this job finished. Start it again — the saved video is reused, so nothing is downloaded twice.'
      : 'FAILED: the app was closed before this job finished. Start it again to finish it.';
    await appendText(path.join(dir, 'log.txt'), `\n${nowLocal()}  ${message}\n`);
    if (meta) {
      // the download may have finished after the record was last written: point the record at it
      const download = meta.download?.file ? meta.download : videos[0] ? { file: path.join('downloads', videos[0]), interrupted: true } : meta.download;
      await writeJson(path.join(dir, 'job.json'), { ...meta, download, status: 'error', phase: 'error', error: message });
    }
  }

  for (const d of await readdir(WORK_DIR, { withFileTypes: true }).catch(() => [])) {
    if (!d.isDirectory()) continue;
    const dir = path.join(WORK_DIR, d.name);
    const age = now - (await stat(dir).catch(() => ({ mtimeMs: now }))).mtimeMs;
    if (!(await hasBigFile(dir)) || age > TEMP_KEEP_DAYS * 24 * 3600 * 1000) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
