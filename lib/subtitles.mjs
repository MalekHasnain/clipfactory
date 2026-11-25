// On-screen subtitles. Many game videos carry their own subtitles in the picture. They are the
// exact dialogue, while the speech-to-text only hears it — and mishears game dialogue at times.
// The Mac's own text recognition reads them (tools/ocr-text.swift): no network, no AI service,
// no cost.
import { mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from './config.mjs';
import { run, runCapture, tool, fmtTime } from './tools.mjs';

export const OCR_SOURCE = path.join(APP_ROOT, 'tools', 'ocr-text.swift');
export const OCR_BINARY = path.join(APP_ROOT, 'bin', 'ocr-text');
export const FRAMES_PER_SECOND = 2; // a subtitle line stays for two or three seconds: two pictures a second catch every line
export const MAX_FRAMES = 150; // longer clips are sampled a little less densely
export const BAND = 0.45; // only the lower 45 % of the picture is looked at: that is where subtitles live (money and ammo sit at the top)
const MAX_SIDE = 0.14; // how far the middle of a subtitle may be from the middle of the picture
const MAX_LINE_SECONDS = 8; // real subtitles change every few seconds; text that stays longer is a banner
// A channel's own banner at the bottom centre ("ENJOYING THE VIDEO? — SUBSCRIBE • LIKE") is no subtitle.
const PROMO = /subscri|\bsmash\b|\bhit (that|the) (like|bell)\b|thanks? (for|4) watching|turn on (the )?notifications|e[nj]+o?y\w* (the|this|my) vide|watch (my )?next|more videos|comment below/i;
const realWords = (s) => (normal(s).match(/[\p{L}\p{N}]{2,}/gu) || []).length; // words of two or more letters: "I LIKE" and "RADI" are fragments, not dialogue
const AT_ONCE = 3; // clips read at the same time

// The text reader's language ("en" → "en-US"). Languages it does not know: it detects them itself.
const VISION_LANGUAGES = { en: 'en-US', fr: 'fr-FR', it: 'it-IT', de: 'de-DE', es: 'es-ES', pt: 'pt-BR', zh: 'zh-Hans', ja: 'ja-JP', ko: 'ko-KR', ru: 'ru-RU', uk: 'uk-UA' };
export const visionLanguage = (language) => VISION_LANGUAGES[String(language || 'en').split(/[-_]/)[0].toLowerCase()] || null;

// ---------- the pure part: pictures → subtitle lines (no files, no programs; covered by tests) ----------

const normal = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const hasWords = (s) => /\p{L}{2,}/u.test(normal(s)); // "00:14.744" or "20 80" (game counters) are no subtitle

// How many single-letter changes turn one text into the other.
function changesBetween(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
// The same subtitle as the text reader saw it in two neighbouring pictures — it can differ by a
// letter or an apostrophe ("isn't" / "isn t"). Two different lines are never this close.
export const sameSubtitle = (a, b) => {
  const x = normal(a);
  const y = normal(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return changesBetween(x, y) <= Math.min(2, Math.max(1, Math.round(Math.min(x.length, y.length) * 0.08)));
};

// The subtitle boxes of one picture: at the bottom centre of the picture, top line first.
export const subtitleBoxes = (frame) => (Array.isArray(frame?.lines) ? frame.lines : [])
  .filter((l) => l && typeof l.text === 'string')
  .map((l) => ({ ...l, cx: Number(l.x) + Number(l.w) / 2 }))
  .filter((l) => Math.abs(l.cx - 0.5) <= MAX_SIDE && hasWords(l.text))
  .sort((a, b) => Number(b.y) - Number(a.y));
const textOf = (boxes) => boxes.map((l) => l.text.replace(/\s+/g, ' ').trim()).join(' ');

// `frames` = the text reader's answer for each picture, in time order; picture i was taken at
// `start + i * step` seconds. Neighbouring pictures with the same subtitle become one line.
export function subtitleLinesFromFrames(frames, { start = 0, step = 1 / FRAMES_PER_SECOND } = {}) {
  const groups = [];
  frames.forEach((frame, i) => {
    const t = start + i * step;
    const text = textOf(subtitleBoxes(frame));
    if (!text) return;
    const last = groups.at(-1);
    if (last && t - last.end <= step * 1.5 && sameSubtitle(last.variants[0], text)) { last.variants.push(text); last.end = t; return; }
    groups.push({ start: t, end: t, variants: [text] });
  });
  // of the slightly different readings of one line, the one seen most often is kept
  const lines = groups.map(({ start, end, variants }) => {
    const seen = new Map();
    for (const v of variants) seen.set(v, (seen.get(v) || 0) + 1);
    const text = [...seen.keys()].sort((a, b) => seen.get(b) - seen.get(a) || variants.indexOf(a) - variants.indexOf(b))[0];
    return { start, end: end + step, text };
  });
  // only real dialogue: no channel banner, no stray fragments, nothing that stays like a banner
  return lines.filter((l) => realWords(l.text) >= 2 && !PROMO.test(l.text) && l.end - l.start <= MAX_LINE_SECONDS);
}

// Subtitle lines as text for the title writer and the text pack: "[00:05] Get in the car", one line each.
export const subtitleText = (lines) => lines.map((l) => `[${fmtTime(l.start)}] ${l.text}`).join('\n');

// ---------- the real part: the helper program, pictures from the video, reading ----------

// Reading text in pictures works on a Mac. The helper program is built once, with the Swift compiler.
export const ocrSupported = () => process.platform === 'darwin';
let toolState = null; // 'ready' | 'missing'
export async function ensureOcrTool({ log = () => {} } = {}) {
  if (!ocrSupported()) return false;
  if (toolState === 'ready' || existsSync(OCR_BINARY)) { toolState = 'ready'; return true; }
  if (toolState === 'missing') return false;
  try {
    const found = await runCapture('xcrun', ['--find', 'swiftc']);
    if (found.code !== 0) throw new Error('no Swift compiler');
    log('Building the text reader for on-screen subtitles (done once, about 3 seconds)…');
    await mkdir(path.dirname(OCR_BINARY), { recursive: true });
    await run('xcrun', ['swiftc', '-O', OCR_SOURCE, '-o', OCR_BINARY]);
    toolState = existsSync(OCR_BINARY) ? 'ready' : 'missing';
  } catch (e) {
    toolState = 'missing';
    log(`On-screen subtitles cannot be read on this Mac (${String(e.message).slice(0, 80)}) — titles use the heard text.`);
  }
  return toolState === 'ready';
}

// Read the text (with its place in the picture) of picture files. Returns one { file, lines } per picture.
export async function ocrImages(files, language = 'en') {
  const lang = visionLanguage(language);
  const args = [...(lang ? ['--lang', lang] : ['--detect-language']), ...files];
  const r = await runCapture(OCR_BINARY, args);
  const byFile = new Map();
  for (const line of String(r.out || '').split('\n')) {
    try { const d = JSON.parse(line); if (d && typeof d.file === 'string') byFile.set(d.file, d); } catch { /* not a JSON line */ }
  }
  return files.map((file) => ({ file, lines: Array.isArray(byFile.get(file)?.lines) ? byFile.get(file).lines : [] }));
}

// Two pictures a second from the lower part of the clip → its subtitle lines (with times in the whole video).
export async function readClipSubtitles({ sourceFile, clip, dir, language = 'en' }) {
  await mkdir(dir, { recursive: true });
  const seconds = Math.max(1, clip.end - clip.start);
  const step = Math.max(1 / FRAMES_PER_SECOND, seconds / MAX_FRAMES);
  await run(tool('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', '-ss', clip.start.toFixed(2), '-to', clip.end.toFixed(2), '-i', sourceFile,
    '-vf', `fps=1/${step},crop=iw:ih*${BAND}:0:ih*${1 - BAND}`, '-q:v', '4', path.join(dir, 'f%03d.jpg')]);
  const files = (await readdir(dir)).filter((f) => /\.jpe?g$/i.test(f)).sort().map((f) => path.join(dir, f));
  const frames = await ocrImages(files, language);
  await rm(dir, { recursive: true, force: true });
  const lines = subtitleLinesFromFrames(frames, { start: clip.start, step });
  return lines.length ? { lines, text: subtitleText(lines) } : null;
}

// The on-screen subtitles of every clip of a job (aligned with `clips`; null where none were
// found). Needs the video on this disk. A video that shows no subtitles in its first clips has
// none at all, so the rest is not read.
export async function readSubtitles({ sourceFile, clips, work, language = 'en', log = () => {}, setPhase = () => {} }) {
  const out = clips.map(() => null);
  if (!sourceFile || !clips.length) return out;
  if (!(await ensureOcrTool({ log }))) return out;
  const root = path.join(work, 'subtitles');
  await rm(root, { recursive: true, force: true });
  let withText = 0;
  let tried = 0;
  let firstBatch = true;
  for (let i = 0; i < clips.length; i += AT_ONCE) {
    const gap = clips.slice(i, i + AT_ONCE);
    setPhase(`reading on-screen subtitles ${Math.min(i + AT_ONCE, clips.length)}/${clips.length}`);
    const t0 = Date.now();
    await Promise.all(gap.map(async (clip, k) => {
      try { out[i + k] = await readClipSubtitles({ sourceFile, clip, dir: path.join(root, String(i + k)), language }); } catch { out[i + k] = null; }
      tried++;
      if (out[i + k]) withText++;
    }));
    // the Mac's text reader loads once after the computer was started; that first moment can take a minute
    if (firstBatch) { firstBatch = false; if (Date.now() - t0 > 20000) log('The text reader needed a moment to start (first use since the computer was started) — from now on it is fast.'); }
    if (tried >= Math.min(3, clips.length) && withText === 0) break;
  }
  await rm(root, { recursive: true, force: true });
  log(withText
    ? `On-screen subtitles read for ${withText} of ${clips.length} clip${clips.length === 1 ? '' : 's'} (the exact words written in the picture).`
    : 'No on-screen subtitles found in this video — titles use the heard text.');
  return out;
}
