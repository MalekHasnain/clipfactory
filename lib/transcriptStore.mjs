// Saved transcripts, so a video is never transcribed twice.
// A transcript is saved with the engine that made it; older saves without that mark are not trusted.
import path from 'node:path';
import { stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { CACHE_DIR } from './config.mjs';
import { readJson, writeJson } from './storage.mjs';
import { cleanSegments } from './transcribe.mjs';

const cacheFile = (key) => path.join(CACHE_DIR, `${createHash('sha1').update(key).digest('hex').slice(0, 16)}.json`);

// What a transcript is saved under: the YouTube video id, or the file path plus size and change
// time (a file that changed — still recording? — must be transcribed again).
export async function transcriptKey(j) {
  if (j.source === 'youtube') return j.videoId ? `yt:${j.videoId}` : `url:${j.url}`;
  const st = await stat(j.url);
  return `file:${j.url}|${st.size}|${Math.round(st.mtimeMs)}`;
}

// Returns the saved sentences (cleaned) or null when there is no trusted save for this key.
export async function loadCached(key, duration) {
  const saved = await readJson(cacheFile(key));
  if (!saved?.engine || !Array.isArray(saved.segments)) return null;
  return cleanSegments(saved.segments, duration);
}

export async function saveCached(key, j, segments, engine) {
  await writeJson(cacheFile(key), { key, source: j.url, title: j.title, savedAt: new Date().toISOString(), engine, segments });
}
