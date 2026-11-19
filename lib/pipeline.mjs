// ClipFactory pipeline: YouTube URL -> audio -> transcript -> AI moments -> MP4 clips.
// Zero npm dependencies. The Groq key lives in ../.env and is NEVER logged or returned.
import { spawn, spawnSync } from 'node:child_process';
import { readFile, writeFile, readdir, mkdir, chmod, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ENV_FILE = path.join(ROOT, '.env');
export const EXPORTS_DIR = path.join(ROOT, 'exports');
const GROQ_BASE = 'https://api.groq.com/openai/v1';
const STT_MODEL = 'whisper-large-v3-turbo';
const LLM_MODEL = 'openai/gpt-oss-120b';
const CHUNK_SEC = 600; // split long audio into 10-minute chunks for the 25MB upload limit

// ---------- env / key ----------
let envCache = null;
async function loadEnv() {
  if (envCache) return envCache;
  envCache = {};
  if (existsSync(ENV_FILE)) {
    for (const line of (await readFile(ENV_FILE, 'utf8')).split('\n')) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m) envCache[m[1]] = m[2].trim();
    }
  }
  return envCache;
}
export async function hasKey() { return !!(await loadEnv()).GROQ_API_KEY; }
export async function saveKey(key) {
  await writeFile(ENV_FILE, `GROQ_API_KEY=${key.trim()}\n`, { mode: 0o600 });
  await chmod(ENV_FILE, 0o600);
  envCache = null;
}

// ---------- helpers ----------
const TOOLS = {};
for (const t of ['yt-dlp', 'ffmpeg']) {
  const r = spawnSync('zsh', ['-lc', `command -v ${t}`], { encoding: 'utf8' });
  TOOLS[t] = (r.stdout || '').trim() || t;
}

function run(cmd, args, onLine) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let lastLine = '';
    const feed = (d) => {
      for (const line of d.toString().split(/[\r\n]+/)) if (line) { lastLine = line; onLine?.(line); }
    };
    p.stdout.on('data', feed);
    p.stderr.on('data', feed);
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} failed: ${lastLine.slice(0, 300)}`))));
  });
}

const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const errReason = (err) => ((err || '').match(/ERROR:\s*(.+)/) || [])[1]?.slice(0, 200) || '';

// ---------- job state ----------
let job = null;
export function currentJob() { return job; }
function log(msg) {
  job.log.push(`${new Date().toLocaleTimeString()}  ${msg}`);
  if (job.log.length > 400) job.log.splice(0, job.log.length - 400);
}

export async function startJob(url, opts = {}) {
  if (job && job.status === 'running') throw new Error('A job is already running — wait for it to finish first.');
  if (!/^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//.test(url)) throw new Error('Please paste a valid YouTube link (youtube.com or youtu.be).');
  if (!(await hasKey())) throw new Error('No Groq API key saved yet — add your free key first (box at the top).');

  job = {
    id: new Date().toISOString().replace(/[-:TZ]/g, '').slice(0, 14),
    url, status: 'running', phase: 'preparing', title: '', duration: 0,
    clipsWanted: Math.min(10, Math.max(1, Number(opts.clipsWanted) || 5)),
    minLen: Math.min(180, Math.max(5, Number(opts.minLen) || 20)),
    maxLen: Math.min(300, Math.max(10, Number(opts.maxLen) || 60)),
    useCookies: !!opts.useCookies,
    log: [], clips: [], error: null,
  };
  runJob().catch((e) => { job.status = 'error'; job.error = e.message; log('FAILED: ' + e.message); });
  return job;
}

async function runJob() {
  const work = path.join(ROOT, 'work', job.id);
  await mkdir(work, { recursive: true });
  const cookieArgs = job.useCookies ? ['--cookies-from-browser', 'chrome'] : [];
  try {
    // 1) video info
    job.phase = 'info'; log('Reading video info…');
    const info = await new Promise((resolve, reject) => {
      const p = spawn(TOOLS['yt-dlp'], ['-J', '--no-playlist', ...cookieArgs, job.url]);
      let out = '', err = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (err += d));
      p.on('error', reject);
      p.on('close', () => (out ? resolve(JSON.parse(out)) : reject(new Error(`Could not read video info. ${errReason(err)}`))));
    });
    job.title = info.title || 'video';
    job.duration = Math.round(info.duration || 0);
    if (info.is_live) throw new Error('This is a LIVE stream. Wait until it ends, then paste the video (VOD) link.');
    if (!job.duration) throw new Error('Could not read video length. Is the link valid and public?');
    log(`"${job.title}" — ${fmt(job.duration)} long`);

    // 2) audio download
    job.phase = 'audio'; log('Downloading audio…');
    await run(TOOLS['yt-dlp'], ['-f', 'bestaudio/best', '-o', path.join(work, 'audio.%(ext)s'), '--no-playlist', ...cookieArgs, job.url],
      (l) => { const m = l.match(/\[download\]\s+(\d+\.\d+)%/); if (m) job.phase = `audio ${m[1]}%`; });
    const audioFile = (await readdir(work)).find((f) => f.startsWith('audio.'));
    if (!audioFile) throw new Error('Audio download produced no file.');

    // 3) chunk + transcribe via Groq Whisper
    job.phase = 'transcribe'; log('Preparing audio for transcription…');
    const chunksDir = path.join(work, 'chunks');
    await mkdir(chunksDir, { recursive: true });
    await run(TOOLS.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', path.join(work, audioFile), '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libopus', '-b:a', '24k', '-f', 'segment', '-segment_time', String(CHUNK_SEC), '-reset_timestamps', '1', path.join(chunksDir, 'seg%03d.opus')]);
    const key = (await loadEnv()).GROQ_API_KEY;
    const chunkFiles = (await readdir(chunksDir)).filter((f) => f.endsWith('.opus')).sort();
    const segments = [];
    for (let i = 0; i < chunkFiles.length; i++) {
      job.phase = `transcribe ${i + 1}/${chunkFiles.length}`; log(`Transcribing part ${i + 1} of ${chunkFiles.length}…`);
      const fd = new FormData();
      fd.append('file', new Blob([await readFile(path.join(chunksDir, chunkFiles[i]))], { type: 'audio/opus' }), chunkFiles[i]);
      fd.append('model', STT_MODEL);
      fd.append('response_format', 'verbose_json');
      fd.append('timestamp_granularities[]', 'segment');
      const res = await fetch(`${GROQ_BASE}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: fd });
      if (!res.ok) throw new Error(`Transcription failed (HTTP ${res.status}). ${errReason(await res.text())}`);
      const data = await res.json();
      const off = i * CHUNK_SEC;
      for (const s of data.segments || []) segments.push({ start: s.start + off, end: s.end + off, text: (s.text || '').trim() });
    }
    if (!segments.length) throw new Error('No speech found in this video — the AI needs spoken words to work with.');
    log(`Transcript ready: ${segments.length} lines.`);

    // 4) AI picks moments
    job.phase = 'moments'; log('AI is picking the best moments…');
    const moments = await pickMoments(segments, key);
    log(`AI picked ${moments.length} moment${moments.length === 1 ? '' : 's'}.`);

    // 5) cut clips (downloads only the needed seconds)
    const slug = (job.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)) || 'video';
    const outDir = path.join(EXPORTS_DIR, `${job.id}-${slug}`);
    await mkdir(outDir, { recursive: true });
    for (let i = 0; i < moments.length; i++) {
      const m = moments[i];
      job.phase = `clips ${i + 1}/${moments.length}`;
      log(`Cutting ${i + 1}/${moments.length}: "${m.title}" [${fmt(m.start)}–${fmt(m.end)}]`);
      const name = `${String(i + 1).padStart(2, '0')}-${(m.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)) || 'clip'}`;
      await run(TOOLS['yt-dlp'], [
        '--download-sections', `*${m.start.toFixed(1)}-${m.end.toFixed(1)}`,
        '-f', 'bv*[height<=1080]+ba/b[height<=1080]/b',
        '--force-keyframes-at-cuts', '--merge-output-format', 'mp4',
        '--no-playlist', '-o', path.join(outDir, `${name}.%(ext)s`), ...cookieArgs, job.url,
      ]);
      job.clips.push({ title: m.title, hook: m.hook, reason: m.reason, start: Math.round(m.start), end: Math.round(m.end), file: path.join(outDir, `${name}.mp4`) });
    }
    job.phase = 'done'; job.status = 'done';
    log('DONE — clips are in the exports folder. Click "Open exports folder".');
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

async function pickMoments(segments, key) {
  const dur = segments[segments.length - 1].end;
  const lines = [];
  let cur = null;
  for (const s of segments) {
    if (!cur || s.start - cur.start > 25) { if (cur) lines.push(`[${fmt(cur.start)}] ${cur.text}`); cur = { start: s.start, text: s.text }; }
    else cur.text += ' ' + s.text;
  }
  if (cur) lines.push(`[${fmt(cur.start)}] ${cur.text}`);
  const transcript = lines.join('\n').slice(0, 60000);

  const user = `Video duration: ${Math.round(dur)} seconds.
Pick the ${job.clipsWanted} BEST moments from this transcript for short viral clips.
Rules:
- each clip ${job.minLen}-${job.maxLen} seconds long
- start_s and end_s must be between 0 and ${Math.round(dur)}
- moments must NOT overlap each other
- prefer: strong hooks, emotion, surprising facts, funny punchlines, quotable lines
Return ONLY JSON: {"clips":[{"title":"2-5 word title","hook":"one catchy sentence","start_s":number,"end_s":number,"reason":"why viral-worthy","score":1to10}]}

TRANSCRIPT:
${transcript}`;

  const res = await fetch(`${GROQ_BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: LLM_MODEL, temperature: 0.7, max_tokens: 2500,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'You are an expert short-form video editor for YouTube Shorts and TikTok. You return only valid JSON.' },
        { role: 'user', content: user },
      ],
    }),
  });
  if (!res.ok) throw new Error(`AI moment-picking failed (HTTP ${res.status}). ${errReason(await res.text())}`);
  const data = await res.json();
  let parsed;
  try { parsed = JSON.parse(data.choices[0].message.content); } catch { throw new Error('AI returned unreadable output — try again.'); }

  const cleaned = (parsed.clips || parsed.moments || [])
    .map((c) => ({ title: String(c.title || 'Clip').slice(0, 60), hook: String(c.hook || '').slice(0, 160), reason: String(c.reason || '').slice(0, 240), start: Number(c.start_s), end: Number(c.end_s), score: Number(c.score) || 5 }))
    .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end))
    .map((c) => ({ ...c, start: Math.max(0, c.start), end: Math.min(dur - 1, c.end) }))
    .filter((c) => c.end - c.start >= Math.min(10, job.minLen))
    .sort((a, b) => b.score - a.score);

  const picked = [];
  for (const c of cleaned) {
    if (picked.some((p) => c.start < p.end && p.start < c.end)) continue;
    picked.push(c);
    if (picked.length >= job.clipsWanted) break;
  }
  if (!picked.length) throw new Error('AI found no usable moments — try again or use a video with more speech.');
  return picked.sort((a, b) => a.start - b.start);
}
