// Where jobs live: /Users/mac/clipfactory/<number> - <video title>/ with sub-folders.
import path from 'node:path';
import { readdir, readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DATA_DIR } from './config.mjs';

export const JOB_DIR_RE = /^(\d{3}) - (.+)$/;
export const SUBFOLDERS = ['clips', 'upload pack', 'transcripts', 'downloads', 'job info'];

// Make any text safe as a file or folder name (no forbidden characters, not too long).
export function safeName(name, maxChars = 80, maxBytes = 220) {
  let chars = Array.from(String(name ?? '').normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')        // not allowed in file names
    .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '')      // invisible format marks
    .replace(/\s+/g, ' ').trim());
  let cut = false;
  const bytesOf = (arr) => Buffer.byteLength(arr.join(''), 'utf8');
  while (chars.length > maxChars || bytesOf(chars) > maxBytes) { chars = chars.slice(0, -1); cut = true; }
  let s = chars.join('');
  if (cut) {
    const sp = s.lastIndexOf(' ');                 // too long: shorten between words, never inside one
    if (sp >= maxChars * 0.5) s = s.slice(0, sp);
  }
  s = s.replace(/^[\s.]+|[\s.]+$/g, '').trim();
  return s || 'video';
}

export const padNumber = (n) => String(n).padStart(3, '0');
// The folder name is the full video title (YouTube titles are at most 100 characters).
export function jobFolderName(number, title) { return `${padNumber(number)} - ${safeName(title, 120, 240)}`; }

// The next free job number (one more than the highest numbered job folder; files are ignored).
export async function nextJobNumber(dataDir = DATA_DIR) {
  let max = 0;
  let entries = [];
  try { entries = await readdir(dataDir, { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const d of entries) {
    if (!d.isDirectory()) continue;
    const m = JOB_DIR_RE.exec(d.name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

export async function createJobFolders(dir) {
  for (const sub of SUBFOLDERS) await mkdir(path.join(dir, sub), { recursive: true });
}

export async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
}

export async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2));
  await rename(tmp, file);
}

export async function writeText(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

export async function appendText(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text, { flag: 'a' });
}

const namesOf = async (dir) => { try { return await readdir(dir); } catch { return []; } };
// A finished clip file ("<title>.mp4"). A half-written "*.tmp.mp4", left when the app was closed
// in the middle of cutting, is not a clip.
export const isClipFile = (name) => /\.mp4$/i.test(name) && !/\.tmp\.mp4$/i.test(name);
const countMp4 = async (dir) => (await namesOf(dir)).filter(isClipFile).length;

// Every job folder with its summary, lowest number first.
export async function listJobs(dataDir = DATA_DIR) {
  let entries = [];
  try { entries = await readdir(dataDir, { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const jobs = [];
  for (const d of entries) {
    if (!d.isDirectory()) continue;
    const m = JOB_DIR_RE.exec(d.name);
    if (!m) continue;
    const dir = path.join(dataDir, d.name);
    const meta = (await readJson(path.join(dir, 'job info', 'job.json'))) || {};
    jobs.push({
      number: Number(m[1]), folder: d.name, path: dir,
      title: meta.title || m[2], clips: await countMp4(path.join(dir, 'clips')),
      status: meta.status || 'done', created: meta.created || meta.started || null, source: meta.source || null,
      duration: meta.duration || 0, videoId: meta.videoId || null,
      hasDownload: !!(meta.download && meta.download.file),
    });
  }
  return jobs.sort((a, b) => a.number - b.number);
}

// An earlier job that already has this YouTube video saved in its downloads folder.
// `accept` (optional) is asked about each candidate — `await accept(file, meta, job)` — so a copy
// that is not good enough is skipped and the next job's copy is tried.
export async function findJobWithDownload(videoId, dataDir = DATA_DIR, accept = null) {
  if (!videoId) return null;
  for (const j of await listJobs(dataDir)) {
    if (j.videoId !== videoId || !j.hasDownload) continue;
    const meta = (await readJson(path.join(j.path, 'job info', 'job.json'))) || {};
    const file = path.join(j.path, String(meta.download?.file || ''));
    if (!existsSync(file)) continue;
    if (accept && !(await accept(file, meta, j))) continue;
    return { job: j, file, meta };
  }
  return null;
}
