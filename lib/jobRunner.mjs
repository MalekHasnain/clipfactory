// One job from start to finish:
// read video info → job folder → get the video → transcribe → make clips → save everything.
import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { WORK_DIR, hasGroqKey, hasZaiKey } from './config.mjs';
import { nowLocal } from './tools.mjs';
import { localWhisper } from './transcribe.mjs';
import { MAX_CLIPS } from './clips.mjs';
import { YOUTUBE_RE, VIDEO_RE, QUALITIES, LAYOUTS, DEFAULT_QUALITY, DEFAULT_LAYOUT } from './video.mjs';
import { readInfo, openJobFolder, getVideo, getTranscript } from './jobSource.mjs';
import { makeClips } from './makeClips.mjs';
import { tidyUp } from './jobEnd.mjs';

let job = null;
export function currentJob() { return job; }
const plural = (n) => (n === 1 ? '' : 's');

// `deps` is used by the automatic tests only: a stand-in AI (`llm`) and a stand-in
// speech-to-text (`transcribe`), so a whole job can be run without network or Whisper.
export async function startJob(opts = {}, deps = {}) {
  if (job && job.status === 'running') throw new Error('A job is already running — wait for it to finish first.');
  const localPath = String(opts.localPath || '').trim();
  const url = String(opts.url || '').trim();
  const isLocal = !!localPath;
  if (isLocal) {
    if (!existsSync(localPath)) throw new Error(`File not found: ${localPath}`);
    if (!VIDEO_RE.test(localPath)) throw new Error('That does not look like a video file (mp4, mov, mkv, flv, ts, webm…).');
  } else if (!YOUTUBE_RE.test(url)) {
    throw new Error('Paste a valid YouTube link (youtube.com or youtu.be) — or use the Local file tab.');
  }
  const num = (v, def) => { const n = Number(v); return Number.isFinite(n) ? n : def; };
  const minLen = Math.min(180, Math.max(5, num(opts.minLen, 20)));
  const maxLen = Math.min(300, Math.max(10, num(opts.maxLen, 60)));
  if (maxLen <= minLen) throw new Error('"Max seconds" must be bigger than "Min seconds".');
  if (!(await hasZaiKey()) && !(await hasGroqKey())) throw new Error('No AI key saved yet — add a Z.AI or Groq key first (box at the top).');
  if (!localWhisper() && !(await hasGroqKey())) throw new Error('Speech-to-text needs Whisper on this Mac, or a Groq key.');

  const clipsWanted = Math.round(Math.min(MAX_CLIPS, Math.max(1, num(opts.clipsWanted, 5))));
  job = {
    id: nowLocal().replace(/[^0-9]/g, ''),
    source: isLocal ? 'local' : 'youtube', url: isLocal ? localPath : url,
    status: 'running', phase: 'preparing', title: '', duration: 0, videoId: null, description: '', tags: [],
    clipsWanted, clipsRequested: clipsWanted, minLen, maxLen, // "requested" = the number the owner typed; it is never changed
    quality: QUALITIES.includes(Number(opts.quality)) ? Number(opts.quality) : DEFAULT_QUALITY,
    layout: LAYOUTS.includes(opts.layout) ? opts.layout : DEFAULT_LAYOUT, // a Short is a vertical video
    keepVideo: opts.keepVideo === undefined ? true : !!opts.keepVideo,
    vision: opts.vision === undefined ? true : !!opts.vision,
    language: String(opts.language || 'auto'),
    topic: String(opts.topic || '').trim().replace(/\s+/g, ' ').slice(0, 120), // the owner's keyword for a local recording
    useCookies: !!opts.useCookies,
    number: null, folder: null, folderName: null, download: null, transcript: null, keywords: null,
    started: new Date().toISOString(), finished: null,
    log: [], clips: [], notice: '', error: null,
  };
  const started = job;
  // runJob reports its own success or failure inside the job; this only catches a failure of that book-keeping itself
  runJob(started, deps).catch((e) => { started.status = 'error'; started.phase = 'error'; started.error = String(e?.message || e); });
  return started;
}

async function runJob(j, deps = {}) {
  const log = (msg) => { j.log.push(`${nowLocal().slice(11)}  ${msg}`); if (j.log.length > 600) j.log.splice(0, j.log.length - 600); };
  const setPhase = (p) => { j.phase = p; };
  const work = path.join(WORK_DIR, j.id);
  const ctx = {
    j, log, setPhase, work,
    cookieArgs: j.useCookies ? ['--cookies-from-browser', 'chrome'] : [],
    llm: deps.llm, transcribe: deps.transcribe,
    sourceFile: null, // a video file on this disk: the local file, or the full YouTube download
    dims: { width: 0, height: 0 },
    segments: null,
  };
  let ok = false;
  try {
    await mkdir(work, { recursive: true });
    await readInfo(ctx);
    await openJobFolder(ctx);
    await getVideo(ctx);
    await getTranscript(ctx);
    await makeClips(ctx);
    j.status = 'done';
    j.phase = 'done';
    j.finished = new Date().toISOString();
    log(`DONE — ${j.clips.length} clip${plural(j.clips.length)} saved in: ${j.folder}`);
    ok = true;
  } catch (e) {
    j.status = 'error';
    j.phase = 'error';
    j.error = String(e?.message || e);
    log('FAILED: ' + j.error);
  }
  await tidyUp(j, { ok, work, log });
}
