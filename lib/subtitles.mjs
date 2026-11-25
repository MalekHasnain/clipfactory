// On-screen subtitles. Many game videos carry their own subtitles in the picture. They are the
// exact dialogue, while the speech-to-text only hears it — and mishears game dialogue at times.
// The Mac's own text recognition reads them (tools/ocr-text.swift): no network, no AI service,
// no cost. What the reader saw → subtitle lines is the pure part in lib/subtitleLines.mjs.
import { mkdir, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { APP_ROOT } from './config.mjs';
import { run, runCapture, tool } from './tools.mjs';
import { FRAMES_PER_SECOND, subtitleLinesFromFrames, subtitleText } from './subtitleLines.mjs';

export { FRAMES_PER_SECOND, subtitleLinesFromFrames, subtitleText, sameSubtitle, subtitleBoxes } from './subtitleLines.mjs';

export const OCR_SOURCE = path.join(APP_ROOT, 'tools', 'ocr-text.swift');
export const OCR_BINARY = path.join(APP_ROOT, 'bin', 'ocr-text');
export const MAX_FRAMES = 150; // longer clips are sampled a little less densely
export const BAND = 0.45; // only the lower 45 % of the picture is looked at: that is where subtitles live (money and ammo sit at the top)
const AT_ONCE = 3; // clips read at the same time

// The text reader's language ("en" → "en-US"). Languages it does not know: it detects them itself.
const VISION_LANGUAGES = { en: 'en-US', fr: 'fr-FR', it: 'it-IT', de: 'de-DE', es: 'es-ES', pt: 'pt-BR', zh: 'zh-Hans', ja: 'ja-JP', ko: 'ko-KR', ru: 'ru-RU', uk: 'uk-UA' };
export const visionLanguage = (language) => VISION_LANGUAGES[String(language || 'en').split(/[-_]/)[0].toLowerCase()] || null;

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
  let failed = 0;
  let firstBatch = true;
  let stoppedEarly = false;
  for (let i = 0; i < clips.length; i += AT_ONCE) {
    const gap = clips.slice(i, i + AT_ONCE);
    setPhase(`reading on-screen subtitles ${Math.min(i + AT_ONCE, clips.length)}/${clips.length}`);
    const t0 = Date.now();
    await Promise.all(gap.map(async (clip, k) => {
      try { out[i + k] = await readClipSubtitles({ sourceFile, clip, dir: path.join(root, String(i + k)), language }); } catch { out[i + k] = null; failed++; }
      tried++;
      if (out[i + k]) withText++;
    }));
    // the Mac's text reader loads once after the computer was started; that first moment can take a minute
    if (firstBatch) { firstBatch = false; if (Date.now() - t0 > 20000) log('The text reader needed a moment to start (first use since the computer was started) — from now on it is fast.'); }
    if (tried >= Math.min(3, clips.length) && withText === 0 && i + AT_ONCE < clips.length) { stoppedEarly = true; break; }
  }
  await rm(root, { recursive: true, force: true });
  const many = clips.length === 1 ? '' : 's';
  log(withText
    ? `On-screen subtitles read for ${withText} of ${clips.length} clip${many} (the exact words written in the picture).${failed ? ` ${failed} could not be read.` : ''}`
    : failed
      ? `On-screen subtitles could not be read (${failed} of ${tried} clip${many} failed) — titles use the heard text.`
      : stoppedEarly
        ? `No on-screen subtitles in the first ${tried} clips, so the rest of the video was not read — titles use the heard text.`
        : 'No on-screen subtitles found in this video — titles use the heard text.');
  return out;
}
