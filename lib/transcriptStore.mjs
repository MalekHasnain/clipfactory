// Saved transcripts, so a video is never transcribed twice.
// A transcript is saved with the engine and language that made it; older saves without the
// engine mark are not trusted, and an EMPTY transcript is never saved or trusted (that was a
// failure — for example no speech found — and must be tried again, not repeated forever).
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
// `language` is the language asked for now ('auto' accepts any).
export async function loadCached(key, duration, language = 'auto') {
  const saved = await readJson(cacheFile(key));
  if (!saved?.engine || !Array.isArray(saved.segments) || !saved.segments.length) return null;
  if (language !== 'auto' && saved.language && saved.language !== language) return null; // made in another language
  return cleanSegments(saved.segments, duration);
}

export async function saveCached(key, j, segments, engine, language) {
  if (!segments.length) return; // nothing was heard: a failure, not a transcript
  await writeJson(cacheFile(key), { key, source: j.url, title: j.title, savedAt: new Date().toISOString(), engine, language, segments });
}
