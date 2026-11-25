// Speech-to-text: audio → timed sentences.
// Local Whisper first (on this Mac: free, private, no limits), Groq as the fallback.
import path from 'node:path';
import { readFile, readdir, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tool, run, runCapture, fmtTime } from './tools.mjs';
import { MODELS_DIR, loadEnv } from './config.mjs';
import { fetchPatient, errText } from './llm.mjs';

export const CHUNK_SEC = 1500; // 25-minute pieces
const STT_MODEL = 'whisper-large-v3-turbo';
const GROQ_BASE = 'https://api.groq.com/openai/v1';
// Whisper copies the style of the text it starts from, so this short sample keeps
// punctuation and capital letters in the transcript (English only).
export const STYLE_PROMPT = 'He asked, "Are you coming with me?" She said, "Yes, give me a minute." Then they left the house and drove into the city.';

export function localWhisper() {
  if (process.platform === 'win32') return null;
  const bin = tool('whisper-cli');
  const model = path.join(MODELS_DIR, 'ggml-large-v3-turbo.bin');
  if (!bin || !existsSync(bin) || !existsSync(model)) return null;
  const vad = path.join(MODELS_DIR, 'ggml-silero-v5.1.2.bin');
  return { bin, model, vad: existsSync(vad) ? vad : null };
}

export function whisperArgs(w, { file, base, language, prompt }) {
  const a = ['-m', w.model, '-f', file, '-oj', '-of', base, '-pp', '-t', '8', '-ml', '1', '-sow'];
  if (language && language !== 'auto') a.push('-l', language);
  if (language === 'en' && prompt) a.push('--prompt', prompt);
  if (w.vad) a.push('--vad', '--vad-model', w.vad);
  return a;
}

export function parseWhisperWords(wj, offset = 0) {
  return (wj?.transcription || []).map((s) => ({
    start: (Number(s.offsets?.from) || 0) / 1000 + offset,
    end: (Number(s.offsets?.to) || 0) / 1000 + offset,
    text: String(s.text || '').trim(),
  })).filter((w) => w.text);
}

// Join word timings into sentences: a sentence ends at . ! ? or at a long pause.
export function wordsToSentences(words, { maxGap = 1.5, maxWords = 45 } = {}) {
  const out = [];
  let cur = null;
  for (const w of Array.isArray(words) ? words : []) {
    const text = String(w.text || '').trim();
    if (!text || !Number.isFinite(w.start)) continue;
    const s = Math.max(0, w.start);
    let e = Number.isFinite(w.end) && w.end > s ? w.end : s + 0.3;
    if (e - s > 3) e = s + 3; // no word lasts minutes — that is a timing glitch, not speech
    if (cur && (s - cur.end > maxGap || cur.words >= maxWords)) { out.push(cur); cur = null; }
    if (!cur) cur = { start: s, end: e, text: '', words: 0 };
    cur.text += (cur.text ? ' ' : '') + text;
    cur.end = Math.max(cur.end, e);
    cur.words += 1;
    if (/[.!?\u061F\u06D4\u0964\u3002\uFF01\uFF1F]["')\]\u201D]?$/u.test(text)) { out.push(cur); cur = null; } // . ! ? and the sentence marks of Urdu, Arabic, Hindi (।) and Chinese/Japanese (。
  }
  if (cur) out.push(cur);
  return out.map(({ start, end, text }) => ({ start, end, text: text.replace(/\s+/g, ' ').trim() }));
}

// Text reduced to plain lower-case words for comparing lines. Keeps the letters of EVERY
// language (Urdu, Hindi, Arabic…), not only a–z; accents on Latin letters are dropped.
const normText = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^\p{L}\p{N}\p{M} ]+/gu, ' ').replace(/\s+/g, ' ').trim();

// Lines Whisper is known to invent on music or silence. A lone one can be real speech (a
// creator's sign-off, a polite "Thank you"), so only a GROUP of such lines in a row is removed:
// two or more when a strong phrase is among them, three or more bare "Thank you".
const SIGNOFF = new Set(['thank you for watching', 'thanks for watching', 'thanks for watching the video', 'thank you', 'subscribe', 'subscribed', 'subtitles by the amara org community']);
const STRONG_SIGNOFF = new Set(['thank you for watching', 'thanks for watching', 'thanks for watching the video', 'subscribe', 'subscribed', 'subtitles by the amara org community']);
// Sound-effect tags such as "*music*" or "[Applause]" — not speech.
const TAG_ONLY = /^\s*[*[(_]+\s*(music|applause|silence|breathing|laughing|laughter|wind|engine|noise|sound effects|inhaling|exhaling|typing|footsteps|beeping|ringing)[^]*?[*\])_]+\s*[.!]*$/i;
// Function words of other Latin-script languages. Only words that are never English words and
// are not names or places are listed, so "Los Santos", "Las Venturas", "Uber" or "dove" can
// never trigger it. Two or more in a line = the transcript drifted into another language
// (seen on poor-quality game audio).
const FOREIGN = new Set(('und nicht ich sind wir auf aus nach bei durch ohne wenn auch wieder konnen wurde werden hatten welche vom zur ist eine que oder nichts etwas immer sein haben mich dich dir mir zum sie aber dann nur noch schon machen das ' +
  'avec vous nous sont ils elle cette mais etait etaient etre avoir aussi alors donc leur leurs chez depuis toujours jamais beaucoup rien quelque oui cela comme dans ' +
  'esto pero como cuando donde hacer tiene veces puede aqui quiero puedo muy gente por mas asi gracias gusta hasta luego entonces mismo tambien ser estar tres ' +
  'gli nel anche piu loro questa questi quelle cose perche fanno cosa sono essere avere ' +
  'nao voce isso entao porque estao fazer tinha mais muito obrigado').split(' ').filter(Boolean));

const isForeign = (text) => {
  const words = new Set(normText(text).split(' ').filter(Boolean));
  let hits = 0;
  for (const w of words) if (FOREIGN.has(w)) hits++;
  return hits >= 2;
};

// Remove invented text and impossible timings. `duration` is the real video length in seconds.
export function cleanSegments(segments, duration) {
  const dur = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  const list = (Array.isArray(segments) ? segments : [])
    .filter((s) => s && Number.isFinite(s.start) && Number.isFinite(s.end) && normText(s.text))
    .map((s) => ({ start: Math.max(0, s.start), end: Math.min(s.end, dur), text: String(s.text).replace(/\s+/g, ' ').trim() }))
    .filter((s) => s.end > s.start && s.start < dur)
    .sort((a, b) => a.start - b.start);

  // language drift: only when the other language is a clear minority of a long transcript
  const long = list.filter((s) => s.text.split(' ').length >= 3);
  const foreignCount = long.filter((s) => isForeign(s.text)).length;
  const dropForeign = long.length >= 10 && foreignCount > 0 && foreignCount / long.length < 0.4;

  const out = [];
  let i = 0;
  while (i < list.length) {
    const key = normText(list[i].text);
    let j = i;
    if (key.length >= 8) while (j + 1 < list.length && normText(list[j + 1].text) === key) j++;
    const run = j - i + 1;
    // the same line six or more times in a row, every few seconds = invented (real speech
    // can repeat a short phrase a few times: "Oh my god. Oh my god.")
    if (run >= 6 && (list[j].end - list[i].start) / run <= 6) { i = j + 1; continue; }
    if (SIGNOFF.has(key)) {
      let k = i;
      while (k + 1 < list.length && SIGNOFF.has(normText(list[k + 1].text))) k++;
      const group = list.slice(i, k + 1).map((s) => normText(s.text));
      if ((group.length >= 2 && group.some((t) => STRONG_SIGNOFF.has(t))) || group.length >= 3) { i = k + 1; continue; }
    }
    if (dropForeign && isForeign(list[i].text)) { i++; continue; }
    if (TAG_ONLY.test(list[i].text)) { i++; continue; }
    out.push(list[i]);
    i++;
  }
  return out;
}

const stamp = (t, hours) => (hours ? `${Math.floor(t / 3600)}:${fmtTime(t % 3600)}` : fmtTime(t));

// "[MM:SS] text" lines for the AI and for the saved transcript file. Long videos use [H:MM:SS].
export function transcriptText(segments) {
  const hours = (segments.length ? segments[segments.length - 1].end : 0) >= 3600;
  return segments.map((s) => `[${stamp(s.start, hours)}] ${s.text}`).join('\n');
}
export const fmtStamp = (t, hours) => `[${stamp(t, hours)}]`;

// Group sentences into lines of up to ~25 seconds so the AI reads whole exchanges.
export function toLines(segments) {
  const lines = [];
  let cur = null;
  for (const s of segments) {
    if (!cur || s.start - cur.t > 25) { if (cur) lines.push(cur); cur = { t: s.start, text: s.text }; }
    else cur.text += ' ' + s.text;
  }
  if (cur) lines.push(cur);
  return lines;
}

export function toSrt(segments) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const ts = (s) => {
    const ms = Math.max(0, Math.round(s * 1000));
    return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
  };
  return segments.map((s, i) => `${i + 1}\n${ts(s.start)} --> ${ts(s.end)}\n${s.text}\n`).join('\n');
}

export const countWords = (segments, from = -Infinity, to = Infinity) =>
  segments.filter((s) => s.end > from && s.start < to).reduce((n, s) => n + s.text.split(/\s+/).length, 0);

async function detectLanguage(w, wav, log) {
  const r = await runCapture(w.bin, ['-m', w.model, '-f', wav, '-dl']);
  const m = (r.out + r.err).match(/auto-detected language:\s*([a-z]+)/i);
  const lang = m ? m[1].toLowerCase() : 'en';
  log(`Spoken language detected: ${lang}.`);
  return lang;
}

// sourceFile → timed sentences. Uses chunk files inside workDir (cleaned up by the job).
export async function transcribe({ sourceFile, workDir, duration, language = 'auto', log = () => {}, setPhase = () => {} }) {
  const w = localWhisper();
  const useLocal = !!w;
  const groqKey = (await loadEnv()).GROQ_API_KEY;
  if (!useLocal && !groqKey) throw new Error('Speech-to-text needs Whisper on this Mac, or a Groq key.');
  const t0 = Date.now();
  const chunksDir = path.join(workDir, 'chunks');
  await mkdir(chunksDir, { recursive: true });
  const ext = useLocal ? '.wav' : '.opus';
  const seg = (x) => ['-vn', '-ac', '1', '-ar', '16000', ...(useLocal ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'libopus', '-b:a', '24k']), '-f', 'segment', '-segment_time', String(CHUNK_SEC), '-reset_timestamps', '1', path.join(chunksDir, `seg%03d${x}`)];
  await run(tool('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', '-i', sourceFile, ...seg(ext)]);
  const files = (await readdir(chunksDir)).filter((f) => f.endsWith(ext)).sort();
  if (!files.length) throw new Error('Could not read any audio from this video.');

  let lang = language || 'auto';
  if (useLocal && lang === 'auto') lang = await detectLanguage(w, path.join(chunksDir, files[0]), log);
  const prompt = STYLE_PROMPT;
  log(useLocal
    ? `Transcribing on this Mac with Whisper (${lang})${w.vad ? ' + speech detection' : ''} — free, no limits.`
    : `Transcribing with Groq (${lang === 'auto' ? 'auto language' : lang}).`);

  const raw = [];
  for (let i = 0; i < files.length; i++) {
    const label = `${i + 1}/${files.length}`;
    const off = i * CHUNK_SEC;
    log(`Transcribing part ${label}…`);
    setPhase(`transcribe ${label}`);
    const file = path.join(chunksDir, files[i]);
    if (useLocal) {
      const base = path.join(chunksDir, files[i].slice(0, -ext.length));
      await run(w.bin, whisperArgs(w, { file, base, language: lang, prompt }),
        (line) => { const m = String(line).match(/(\d+)%/); if (m) setPhase(`transcribe ${label} (${m[1]}%)`); });
      if (!existsSync(`${base}.json`)) throw new Error(`Whisper gave no result for part ${label}.`);
      const wj = JSON.parse(await readFile(`${base}.json`, 'utf8'));
      raw.push(...wordsToSentences(parseWhisperWords(wj, off)));
    } else {
      const fd = new FormData();
      fd.append('file', new Blob([await readFile(file)], { type: 'audio/opus' }), files[i]);
      fd.append('model', STT_MODEL);
      fd.append('response_format', 'verbose_json');
      fd.append('timestamp_granularities[]', 'segment');
      if (lang !== 'auto') fd.append('language', lang);
      const res = await fetchPatient(`${GROQ_BASE}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${groqKey}` }, body: fd }, { log, waitMs: 300000, maxTries: 12 });
      if (!res.ok) throw new Error(`Transcription failed (HTTP ${res.status}). ${await errText(res)}`);
      const data = await res.json();
      raw.push(...(data.segments || []).map((s) => ({ start: s.start + off, end: s.end + off, text: (s.text || '').trim() })));
    }
  }
  const segments = cleanSegments(raw, duration);
  log(`${segments.length} sentences of speech found in ${Math.round((Date.now() - t0) / 1000)}s.`);
  return { segments, language: lang };
}
