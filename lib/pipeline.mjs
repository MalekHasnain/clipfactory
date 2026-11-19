// ClipFactory pipeline: YouTube URL OR local video file (OBS recordings, downloads)
//   -> transcript -> AI moments -> MP4 clips.
// Zero npm dependencies. The Groq key lives in ../.env and is NEVER logged or returned.
// Tuned for LONG videos: small audio, 25-min transcription chunks, free-tier auto-pacing,
// windowed moment-picking for huge transcripts. Cross-platform (macOS + Windows).
import { spawn, spawnSync } from 'node:child_process';
import { readFile, writeFile, readdir, mkdir, chmod, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ENV_FILE = path.join(ROOT, '.env');
export const EXPORTS_DIR = path.join(ROOT, 'exports');
const GROQ_BASE = 'https://api.groq.com/openai/v1';
const STT_MODEL = 'whisper-large-v3-turbo';
const LLM_MODEL = 'openai/gpt-oss-120b';
const CHUNK_SEC = 1500; // 25-min chunks (~4.5MB opus) — far under Groq's 25MB limit, fewer API calls
const WINDOW_CHARS = 28000; // transcript windows — empirically safe request size (Groq 413s near ~45k)
const VIDEO_RE = /\.(mp4|mov|mkv|flv|ts|m4v|webm|avi)$/i;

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

// ---------- transcript cache: a failed job must never throw away transcription work ----------
const CACHE_DIR = path.join(ROOT, '.cache');
const cacheKey = (source) => createHash('sha1').update(source).digest('hex').slice(0, 16);
async function loadCachedTranscript(source) {
  const f = path.join(CACHE_DIR, `${cacheKey(source)}.json`);
  if (!existsSync(f)) return null;
  try { return JSON.parse(await readFile(f, 'utf8')); } catch { return null; }
}
async function saveTranscriptCache(source, segments) {
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(path.join(CACHE_DIR, `${cacheKey(source)}.json`), JSON.stringify({ source, savedAt: new Date().toISOString(), segments }));
}

// Groq error bodies are JSON — surface the real message instead of hiding it
async function groqErrText(res) {
  const t = await res.text();
  try { return (JSON.parse(t)?.error?.message || t).slice(0, 200); } catch { return t.slice(0, 200); }
}

// ---------- tools (macOS: from PATH; Windows: bundled ./bin) ----------
function resolveTool(name) {
  if (process.platform === 'win32') {
    const local = path.join(ROOT, 'bin', `${name}.exe`);
    if (existsSync(local)) return local;
    return name;
  }
  const r = spawnSync('zsh', ['-lc', `command -v ${name}`], { encoding: 'utf8' });
  return (r.stdout || '').trim() || name;
}
const TOOLS = {};
for (const t of ['yt-dlp', 'ffmpeg', 'ffprobe']) TOOLS[t] = resolveTool(t);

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

// Groq fetch with free-tier pacing: on 429 (hourly audio-seconds limit, ~7200s/hour)
// wait 5 minutes and continue — very long videos simply take longer, for free.
async function groqFetch(url, init, max429 = 12) {
  let tries5xx = 0, tries429 = 0;
  for (;;) {
    const res = await fetch(url, init);
    if (res.status === 429) {
      if (++tries429 > max429) throw new Error('Groq free-tier limit still reached after 1 hour of waiting — start again later (it keeps your place).');
      log('Groq free-tier hourly limit reached — waiting 5 min, then continuing automatically (normal for very long videos).');
      await new Promise((r) => setTimeout(r, 300000));
      continue;
    }
    if (res.status >= 500) {
      if (++tries5xx >= 4) throw new Error(`Groq server error (HTTP ${res.status}) — try again.`);
      const wait = 20 * tries5xx;
      log(`Groq hiccup (HTTP ${res.status}) — retrying in ${wait}s…`);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    return res;
  }
}

// ---------- job state ----------
let job = null;
export function currentJob() { return job; }
function log(msg) {
  job.log.push(`${new Date().toLocaleTimeString()}  ${msg}`);
  if (job.log.length > 400) job.log.splice(0, job.log.length - 400);
}
const secs = (ms) => `${Math.round((Date.now() - ms) / 1000)}s`;

export async function startJob(opts = {}) {
  if (job && job.status === 'running') throw new Error('A job is already running — wait for it to finish first.');
  const localPath = (opts.localPath || '').trim();
  const url = (opts.url || '').trim();
  const isLocal = !!localPath;
  if (!isLocal && !/^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//.test(url)) throw new Error('Paste a valid YouTube link (youtube.com or youtu.be) — or use the Local file tab.');
  if (isLocal && !existsSync(localPath)) throw new Error(`File not found: ${localPath}`);
  if (isLocal && !VIDEO_RE.test(localPath)) throw new Error('That does not look like a video file (mp4, mov, mkv, flv, ts, webm…).');
  if (!(await hasKey())) throw new Error('No Groq API key saved yet — add your free key first (box at the top).');

  job = {
    id: new Date().toISOString().replace(/[-:TZ]/g, '').slice(0, 14),
    source: isLocal ? 'local' : 'youtube',
    url: isLocal ? localPath : url,
    status: 'running', phase: 'preparing', title: '', duration: 0,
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
    let sourceForAudio; // what ffmpeg chunks audio from
    let sourceName;     // display title

    if (job.source === 'local') {
      // ---- LOCAL FILE (OBS recording / downloaded video): no download at all ----
      job.phase = 'info'; log('Reading video info…');
      const probe = await new Promise((resolve, reject) => {
        const p = spawn(TOOLS.ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=height,codec_type', '-of', 'json', job.url]);
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        p.on('error', reject);
        p.on('close', () => { try { resolve(JSON.parse(out)); } catch { reject(new Error('Could not read this file with ffprobe — is it a valid video?')); } });
      });
      job.duration = Math.round(Number(probe?.format?.duration) || 0);
      if (!job.duration) throw new Error('Could not read video length — the file may be corrupt or still recording.');
      const vidHeights = (probe?.streams || []).filter((s) => s.codec_type === 'video' && s.height).map((s) => s.height);
      job.srcHeight = vidHeights.length ? Math.max(...vidHeights) : 0;
      sourceName = path.basename(job.url).replace(VIDEO_RE, '');
      job.title = sourceName;
      log(`"${sourceName}" — ${fmt(job.duration)} long (local file)`);
      sourceForAudio = job.url;
    } else {
      // ---- YOUTUBE ----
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

      job.phase = 'audio'; log('Downloading audio (compact)…');
      const tAudio = Date.now();
      await run(TOOLS['yt-dlp'], [
        '-f', 'bestaudio[abr<=64]/worstaudio/bestaudio', '-N', '8',
        '-o', path.join(work, 'audio.%(ext)s'), '--no-playlist', ...cookieArgs, job.url,
      ], (l) => { const m = l.match(/\[download\]\s+(\d+\.\d+)%/); if (m) job.phase = `audio ${m[1]}%`; });
      const audioFile = (await readdir(work)).find((f) => f.startsWith('audio.'));
      if (!audioFile) throw new Error('Audio download produced no file.');
      log(`Audio downloaded in ${secs(tAudio)}.`);
      sourceForAudio = path.join(work, audioFile);
    }

    // ---- chunk + transcribe via Groq Whisper (25-min chunks) — cached, resumable ----
    let segments = [];
    const cached = await loadCachedTranscript(job.url);
    if (cached?.segments?.length) {
      segments = cached.segments;
      log('Using saved transcript from an earlier run — skipping transcription entirely.');
    } else {
      job.phase = 'transcribe'; log('Preparing audio for transcription…');
      const tStt = Date.now();
      const chunksDir = path.join(work, 'chunks');
      await mkdir(chunksDir, { recursive: true });
      await run(TOOLS.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', sourceForAudio, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libopus', '-b:a', '24k', '-f', 'segment', '-segment_time', String(CHUNK_SEC), '-reset_timestamps', '1', path.join(chunksDir, 'seg%03d.opus')]);
      const key = (await loadEnv()).GROQ_API_KEY;
      const chunkFiles = (await readdir(chunksDir)).filter((f) => f.endsWith('.opus')).sort();
      for (let i = 0; i < chunkFiles.length; i++) {
        job.phase = `transcribe ${i + 1}/${chunkFiles.length}`; log(`Transcribing part ${i + 1} of ${chunkFiles.length}…`);
        const fd = new FormData();
        fd.append('file', new Blob([await readFile(path.join(chunksDir, chunkFiles[i]))], { type: 'audio/opus' }), chunkFiles[i]);
        fd.append('model', STT_MODEL);
        fd.append('response_format', 'verbose_json');
        fd.append('timestamp_granularities[]', 'segment');
        const res = await groqFetch(`${GROQ_BASE}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: fd });
        if (!res.ok) throw new Error(`Transcription failed (HTTP ${res.status}). ${await groqErrText(res)}`);
        const data = await res.json();
        const off = i * CHUNK_SEC;
        for (const s of data.segments || []) segments.push({ start: s.start + off, end: s.end + off, text: (s.text || '').trim() });
      }
      if (!segments.length) throw new Error('No speech found in this video — the AI needs spoken words to work with.');
      await saveTranscriptCache(job.url, segments); // saved BEFORE any risky step — failures never lose it again
      log(`Transcript ready: ${segments.length} lines, transcribed in ${secs(tStt)}.`);
    }

    // ---- AI picks moments (windowed automatically when the transcript is huge) ----
    job.phase = 'moments'; log('AI is picking the best moments…');
    const tLlm = Date.now();
    const moments = await pickMoments(segments, (await loadEnv()).GROQ_API_KEY);
    log(`AI picked ${moments.length} moment${moments.length === 1 ? '' : 's'} in ${secs(tLlm)}.`);

    // ---- cut clips ----
    const baseName = job.source === 'local' ? sourceName : job.title;
    const slug = (baseName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)) || 'video';
    const outDir = path.join(EXPORTS_DIR, `${job.id}-${slug}`);
    await mkdir(outDir, { recursive: true });
    for (let i = 0; i < moments.length; i++) {
      const m = moments[i];
      job.phase = `clips ${i + 1}/${moments.length}`;
      log(`Cutting ${i + 1}/${moments.length}: "${m.title}" [${fmt(m.start)}–${fmt(m.end)}]`);
      const name = `${String(i + 1).padStart(2, '0')}-${(m.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)) || 'clip'}`;
      const outFile = path.join(outDir, `${name}.mp4`);
      if (job.source === 'local') {
        // frame-accurate cut from the local file, downscaled to 1080p only if taller
        const scaleArgs = job.srcHeight > 1080 ? ['-vf', 'scale=-2:1080'] : [];
        await run(TOOLS.ffmpeg, ['-hide_banner', '-loglevel', 'error',
          '-ss', m.start.toFixed(2), '-to', m.end.toFixed(2), '-i', job.url,
          ...scaleArgs, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
          '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', outFile]);
      } else {
        await run(TOOLS['yt-dlp'], [
          '--download-sections', `*${m.start.toFixed(1)}-${m.end.toFixed(1)}`,
          '-f', 'bv*[height<=1080]+ba/b[height<=1080]/b',
          '--force-keyframes-at-cuts', '--merge-output-format', 'mp4',
          '--no-playlist', '-o', outFile.replace(/\.mp4$/, '.%(ext)s'), ...cookieArgs, job.url,
        ]);
      }
      job.clips.push({ title: m.title, hook: m.hook, reason: m.reason, start: Math.round(m.start), end: Math.round(m.end), file: outFile });
    }
    job.phase = 'done'; job.status = 'done'; job.ok = true;
    log('DONE — clips are in the exports folder. Click "Open exports folder".');
  } finally {
    if (job.ok) await rm(work, { recursive: true, force: true }).catch(() => {});
    // on failure the work folder stays for diagnosis (transcript itself is cached in .cache/)
  }
}

// Build compact "[MM:SS] text" lines from raw whisper segments
function toLines(segments) {
  const lines = [];
  let cur = null;
  for (const s of segments) {
    if (!cur || s.start - cur.start > 25) { if (cur) lines.push({ t: cur.start, text: cur.text }); cur = { start: s.start, text: s.text }; }
    else cur.text += ' ' + s.text;
  }
  if (cur) lines.push({ t: cur.start, text: cur.text });
  return lines;
}

function validateCandidates(raw, lo, hi) {
  return (raw || [])
    .map((c) => ({ title: String(c.title || 'Clip').slice(0, 60), hook: String(c.hook || '').slice(0, 160), reason: String(c.reason || '').slice(0, 240), start: Number(c.start_s), end: Number(c.end_s), score: Number(c.score) || 5 }))
    .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end))
    .map((c) => ({ ...c, start: Math.max(lo, c.start), end: Math.min(hi, c.end) }))
    .filter((c) => c.end - c.start >= Math.min(10, job.minLen))
    .sort((a, b) => b.score - a.score);
}

async function askLLM(key, user, maxTokens = 2500) {
  const res = await groqFetch(`${GROQ_BASE}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: LLM_MODEL, temperature: 0.7, max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'You are an expert short-form video editor for YouTube Shorts and TikTok. You return only valid JSON.' },
        { role: 'user', content: user },
      ],
    }),
  });
  if (!res.ok) throw new Error(`AI failed (HTTP ${res.status}). ${await groqErrText(res)}`);
  const data = await res.json();
  return JSON.parse(data.choices[0].message.content);
}

async function pickMoments(segments, key) {
  const dur = segments[segments.length - 1].end;
  const lines = toLines(segments);
  let rawCandidates;

  if (lines.join('\n').length <= WINDOW_CHARS) {
    // normal path: one call with the whole transcript
    const user = `Video duration: ${Math.round(dur)} seconds.
Pick the ${job.clipsWanted} BEST moments from this transcript for short viral clips.
Rules:
- each clip ${job.minLen}-${job.maxLen} seconds long
- start_s and end_s must be between 0 and ${Math.round(dur)}
- moments must NOT overlap each other
- prefer: strong hooks, emotion, surprising facts, funny punchlines, quotable lines
Return ONLY JSON: {"clips":[{"title":"2-5 word title","hook":"one catchy sentence","start_s":number,"end_s":number,"reason":"why viral-worthy","score":1to10}]}

TRANSCRIPT:
${lines.map((l) => `[${fmt(l.t)}] ${l.text}`).join('\n')}`;
    rawCandidates = (await askLLM(key, user)).clips || [];
  } else {
    // very long video: windowed shortlist, then one final ranking call
    log('Transcript is very long — scanning it in parts…');
    const windows = [];
    let buf = [];
    let size = 0;
    for (const l of lines) {
      buf.push(l); size += l.text.length + 10;
      if (size >= WINDOW_CHARS) { windows.push(buf); buf = []; size = 0; }
    }
    if (buf.length) windows.push(buf);
    const perWindow = Math.min(8, Math.max(3, Math.ceil((job.clipsWanted * 2) / windows.length)));
    rawCandidates = [];
    for (let w = 0; w < windows.length; w++) {
      const win = windows[w];
      const lo = Math.max(0, Math.floor(win[0].t - 30));
      const hi = Math.min(dur, Math.ceil(win[win.length - 1].t + 60));
      job.phase = `scanning ${w + 1}/${windows.length}`; log(`Scanning transcript part ${w + 1} of ${windows.length}…`);
      const user = `This is part ${w + 1} of ${windows.length} of a long video (full length ${Math.round(dur)}s). Part covers ${Math.round(lo)}s to ${Math.round(hi)}s.
Shortlist the ${perWindow} BEST moments in THIS part for short viral clips.
Rules:
- each clip ${job.minLen}-${job.maxLen} seconds long
- start_s/end_s must be between ${lo} and ${hi}
Return ONLY JSON: {"clips":[{"title":"2-5 word title","hook":"one catchy sentence","start_s":number,"end_s":number,"reason":"why viral-worthy","score":1to10}]}

TRANSCRIPT PART:
${win.map((l) => `[${fmt(l.t)}] ${l.text}`).join('\n')}`;
      const out = await askLLM(key, user);
      rawCandidates.push(...validateCandidates(out.clips, lo, hi));
    }
    // final ranking without re-reading the transcript
    const user = `From these candidate moments of one long video, pick the ${job.clipsWanted} BEST for viral shorts (variety across the video matters, no overlapping times).
Return ONLY JSON: {"clips":[{"title":"2-5 word title","hook":"one catchy sentence","start_s":number,"end_s":number,"reason":"why viral-worthy","score":1to10}]}

CANDIDATES:
${JSON.stringify(rawCandidates.map((c) => ({ title: c.title, start_s: c.start, end_s: c.end, reason: c.reason, score: c.score })))}`;
    rawCandidates = (await askLLM(key, user, 1500)).clips || [];
  }

  const cleaned = validateCandidates(rawCandidates, 0, dur).sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of cleaned) {
    if (picked.some((p) => c.start < p.end && p.start < c.end)) continue;
    picked.push(c);
    if (picked.length >= job.clipsWanted) break;
  }
  if (!picked.length) throw new Error('AI found no usable moments — try again or use a video with more speech.');
  return picked.sort((a, b) => a.start - b.start);
}
