// One job from start to finish:
// read video info → get the video → transcribe → find moments → write titles → cut clips → save everything.
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { WORK_DIR, DATA_DIR, hasGroqKey, hasZaiKey } from './config.mjs';
import { fmtTime, nowLocal } from './tools.mjs';
import { transcribe, transcriptText, toSrt, countWords, localWhisper } from './transcribe.mjs';
import { pickMoments } from './moments.mjs';
import { extractKeywords } from './keywords.mjs';
import { writeTitles } from './titleWriter.mjs';
import { packText, packCsv } from './packs.mjs';
import { nextJobNumber, jobFolderName, createJobFolders, findJobWithDownload, safeName, padNumber, readJson, writeJson, writeText, appendText, listJobs } from './storage.mjs';
import { MAX_CLIPS, maxClipsFor } from './clips.mjs';
import { VIDEO_RE, YOUTUBE_RE, QUALITIES, youTubeInfo, probeFile, linkOrCopy, downloadVideo, downloadAudio, cutLocal, cutSection, mbOf } from './video.mjs';
import { lookAtQuietClips } from './vision.mjs';
import { transcriptKey, loadCached, saveCached } from './transcriptStore.mjs';

let job = null;
export function currentJob() { return job; }
const secs = (ms) => `${Math.round((Date.now() - ms) / 1000)}s`;
const plural = (n) => (n === 1 ? '' : 's');
const metaOf = (j) => { const { log, phase, ...rest } = j; return rest; };
const saveMeta = (j) => writeJson(path.join(j.folder, 'job info', 'job.json'), metaOf(j));

export async function startJob(opts = {}) {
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
    quality: QUALITIES.includes(Number(opts.quality)) ? Number(opts.quality) : 1080,
    keepVideo: opts.keepVideo === undefined ? true : !!opts.keepVideo,
    vision: opts.vision === undefined ? true : !!opts.vision,
    language: String(opts.language || 'auto'),
    topic: String(opts.topic || '').trim().replace(/\s+/g, ' ').slice(0, 120), // the owner's keyword for a local recording
    useCookies: !!opts.useCookies,
    number: null, folder: null, folderName: null, download: null, transcript: null,
    started: new Date().toISOString(), finished: null,
    log: [], clips: [], notice: '', error: null,
  };
  runJob(job).catch((e) => { job.status = 'error'; job.phase = 'error'; job.error = String(e?.message || e); }); // only if book-keeping itself fails
  return job;
}

async function runJob(j) {
  const log = (msg) => { j.log.push(`${nowLocal().slice(11)}  ${msg}`); if (j.log.length > 600) j.log.splice(0, j.log.length - 600); };
  const setPhase = (p) => { j.phase = p; };
  const work = path.join(WORK_DIR, j.id);
  const ctx = {
    j, log, setPhase, work,
    cookieArgs: j.useCookies ? ['--cookies-from-browser', 'chrome'] : [],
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

// Step 1 — what is this video and how long is it?
async function readInfo({ j, log, cookieArgs }) {
  j.phase = 'reading video info';
  log('Reading video info…');
  if (j.source === 'local') {
    const p = await probeFile(j.url);
    j.title = path.basename(j.url).replace(VIDEO_RE, '');
    j.duration = Math.round(p.duration);
  } else {
    const info = await youTubeInfo(j.url, cookieArgs);
    if (info.is_live) throw new Error('This is a LIVE stream. Wait until it ends, then use the same link.');
    Object.assign(j, {
      title: String(info.title || 'video').replace(/\s+/g, ' ').trim(),
      duration: Math.round(info.duration || 0),
      videoId: info.id || null,
      description: String(info.description || '').slice(0, 1500),
      tags: Array.isArray(info.tags) ? info.tags.slice(0, 25) : [],
    });
    if (!j.duration) throw new Error('Could not read the video length. Is the link valid and public?');
  }
  log(`"${j.title}" — ${fmtTime(j.duration)} long.`);
  const limit = maxClipsFor(j.duration, j.minLen);
  if (limit < 1) throw new Error(`This video is shorter than ${j.minLen} seconds, so no clip of that length fits.`);
  if (j.clipsWanted > limit) {
    log(`Note: this video can hold at most ${limit} separate clips of ${j.minLen}+ seconds — making ${limit} instead of ${j.clipsWanted}.`);
    j.clipsWanted = limit;
  }
}

// Step 2 — the numbered job folder, named after the video.
async function openJobFolder({ j, log }) {
  j.number = await nextJobNumber();
  j.folderName = jobFolderName(j.number, j.title);
  j.folder = path.join(DATA_DIR, j.folderName);
  await createJobFolders(j.folder);
  log(`Job folder: ${j.folder}`);
  await saveMeta(j);
}

// Step 3 — the video: a local file as it is, or the full YouTube download (saved in the job folder,
// reused when an earlier job already has this video).
async function getVideo(ctx) {
  const { j, log, setPhase, work, cookieArgs } = ctx;
  if (j.source === 'local') {
    ctx.sourceFile = j.url;
    ctx.dims = await probeFile(j.url);
    return;
  }
  const name = path.join('downloads', `${safeName(j.title, 120, 240)}.mp4`);
  const target = path.join(j.folder, name);
  const earlier = await findJobWithDownload(j.videoId);
  if (earlier) {
    await linkOrCopy(earlier.file, target);
    ctx.sourceFile = target;
    ctx.dims = await probeFile(target);
    j.download = { file: name, sizeMB: await mbOf(target), reusedFrom: earlier.job.number };
    log(`Reusing the video saved in job ${padNumber(earlier.job.number)} — no new download.`);
    return;
  }
  if (!j.keepVideo) return;
  log('Downloading the full video once (it is saved in the job folder)…');
  const t0 = Date.now();
  const file = await downloadVideo({ url: j.url, quality: j.quality, cookieArgs, work, setPhase });
  await rename(file, target);
  ctx.sourceFile = target;
  ctx.dims = await probeFile(target);
  if (Math.abs(ctx.dims.duration - j.duration) > j.duration * 0.05 + 10) throw new Error('The downloaded video is shorter than expected — it may be damaged. Please run it again.');
  j.download = { file: name, sizeMB: await mbOf(target), seconds: Math.round((Date.now() - t0) / 1000) };
  log(`Video downloaded and saved: ${j.download.sizeMB} MB in ${j.download.seconds}s.`);
}

// Step 4 — the transcript (saved from an earlier run when there is one in the asked language).
async function getTranscript(ctx) {
  const { j, log, setPhase, work, cookieArgs } = ctx;
  const key = await transcriptKey(j);
  const askedLanguage = j.language;
  let segments = await loadCached(key, j.duration, askedLanguage);
  let engine = 'saved';
  if (segments?.length) {
    log(`Using the transcript saved from an earlier run (${segments.length} sentences) — skipping transcription.`);
  } else {
    // the sound can come from the saved video, or from a small audio-only download
    let audioSource = ctx.sourceFile;
    if (!audioSource) {
      log('Downloading the audio track…');
      audioSource = await downloadAudio({ url: j.url, cookieArgs, work, setPhase });
    }
    const r = await transcribe({ sourceFile: audioSource, workDir: work, duration: j.duration, language: askedLanguage, log, setPhase });
    segments = r.segments;
    j.language = r.language;
    engine = localWhisper() ? 'whisper-local' : 'groq';
    await saveCached(key, j, segments, engine, r.language); // an empty result is not saved, so it is tried again next time
  }
  if (!segments?.length) throw new Error('No speech was found in this video, so the AI has nothing to judge moments by. If the video is not in English, choose its language in the "Spoken language" box and run it again.');
  const dir = path.join(j.folder, 'transcripts');
  await writeText(path.join(dir, 'transcript.txt'), `${transcriptText(segments)}\n`);
  await writeJson(path.join(dir, 'transcript.json'), { source: j.url, title: j.title, language: j.language, sentences: segments });
  await writeText(path.join(dir, 'transcript.srt'), toSrt(segments));
  j.transcript = { file: 'transcripts/transcript.txt', sentences: segments.length, words: countWords(segments), engine };
  ctx.segments = segments;
  log(`Transcript saved: ${segments.length} sentences, ${j.transcript.words} words.`);
}

// Step 5 — moments → keywords → titles → clips → upload packs.
async function makeClips(ctx) {
  const { j, log, setPhase, work, cookieArgs, sourceFile, segments } = ctx;
  const clipsDir = path.join(j.folder, 'clips');
  const packDir = path.join(j.folder, 'upload pack');

  setPhase('finding the best moments');
  log('Finding the best moments…');
  let t0 = Date.now();
  const picked = await pickMoments({ videoTitle: j.title, segments, duration: j.duration, wanted: j.clipsWanted, requested: j.clipsRequested, minLen: j.minLen, maxLen: j.maxLen, log, setPhase });
  if (!picked.clips.length) throw new Error(picked.notice || 'The AI found no usable moments in the speech of this video.');
  j.notice = picked.notice; // shown on screen: e.g. "You asked for 40 clips — 12 were made." and why
  log(`${picked.made} moment${plural(picked.made)} chosen in ${secs(t0)} (asked: ${picked.requested}).`);  if (picked.notice) log('NOTE: ' + picked.notice);

  setPhase('finding keywords');
  log('Finding the main keywords from the video title…');
  // a local recording often has only a date as its name: then the owner's keyword is used, or the topic is read from what is said
  const forKeywords = j.topic || j.title;
  const keywords = await extractKeywords({
    videoTitle: forKeywords, description: j.description, tags: j.tags, log,
    context: j.source === 'local' && !j.topic ? transcriptText(segments).slice(0, 700) : '',
  });
  log(keywords.main ? `Main keyword: "${keywords.main}"${keywords.focus.length ? ` — also: ${keywords.focus.join(', ')}` : ''}.` : 'No main keyword found for this video — titles are written from the clip text alone.');
  j.keywords = keywords;
  const clips = picked.clips.map((m) => ({
    ...m,
    text: segments.filter((s) => s.end > m.start - 3 && s.start < m.end + 3).map((s) => s.text).join(' ').slice(0, 600),
    visual: null,
  }));
  if (j.vision && sourceFile) await lookAtQuietClips({ clips, segments, sourceFile, work, log, setPhase });
  t0 = Date.now();
  setPhase('writing titles');
  log('Writing keyword titles, hook titles, descriptions and tags…');
  const titles = await writeTitles({ videoTitle: forKeywords, keywords, clips, log, setPhase });
  log(`Titles written for ${titles.length} clip${plural(titles.length)} in ${secs(t0)}.`);

  let failedCuts = 0;
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const t = titles[i];
    setPhase(`cutting clip ${i + 1}/${clips.length}`);
    log(`Cutting ${i + 1}/${clips.length}: "${t.title}" [${fmtTime(c.start)}–${fmtTime(c.end)}]`);
    const out = path.join(clipsDir, `${t.fileStem}.mp4`);
    try {
      if (sourceFile) await cutLocal(j, sourceFile, ctx.dims, c, out);
      else await cutSection(j, c, out, work, i, cookieArgs);
      const made = await probeFile(out);
      if (!made.width) throw new Error('The clip has no picture.');
      if (Math.abs(made.duration - (c.end - c.start)) > 1.5) log(`  note: the clip is ${made.duration.toFixed(1)}s long instead of ${(c.end - c.start).toFixed(1)}s (cut at the nearest keyframe).`);
    } catch (e) {
      failedCuts++;
      log(`  could not cut this clip: ${String(e.message).slice(0, 140)}`);
      await rm(out, { force: true }).catch(() => {});
      continue;
    }
    const item = {
      file: path.join('clips', `${t.fileStem}.mp4`), title: t.title, altTitles: t.altTitles, description: t.description, tags: t.tags, hashtags: t.hashtags, untitled: !!t.untitled,
      start: c.start, end: c.end, seconds: Math.round(c.end - c.start), said: c.text, visual: c.visual, reason: c.reason || '',
    };
    await writeText(path.join(packDir, `${t.fileStem}.txt`), packText(item, c, j.title));
    j.clips.push(item);
  }
  if (!j.clips.length) throw new Error('No clips could be cut — read the lines above for the reason.');
  if (failedCuts) j.notice = [j.notice, `${failedCuts} clip${plural(failedCuts)} could not be cut and ${failedCuts === 1 ? 'was' : 'were'} skipped.`].filter(Boolean).join(' ');
  const block = (c) => `${'='.repeat(70)}\n${path.basename(c.file)}\n${'='.repeat(70)}\n${packText(c, c, j.title)}`;
  await writeText(path.join(packDir, 'ALL CLIPS.txt'), `${j.clips.length} clip${plural(j.clips.length)} from: ${j.title}\n\n` + j.clips.map(block).join('\n'));
  await writeText(path.join(packDir, 'upload pack.csv'), packCsv(j.clips.map((c) => ({ ...c, file: path.basename(c.file), videoTitle: j.title }))));
}

// After the job: save its record and log, then remove what is not worth keeping.
async function tidyUp(j, { ok, work, log }) {
  try {
    if (j.folder) {
      await writeText(path.join(j.folder, 'job info', 'log.txt'), `${j.log.join('\n')}\n`);
      await saveMeta(j);
      if (!ok) {
        // keep the folder while something valuable is inside (clips, or the downloaded video)
        const has = async (sub, test) => { try { return (await readdir(path.join(j.folder, sub))).some(test); } catch { return false; } };
        const worth = (await has('clips', (f) => /\.mp4$/i.test(f))) || (await has('downloads', (f) => f.endsWith('.mp4')));
        if (!worth) {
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
    // A finished job has no temp files left. An unfinished one keeps them only while a big
    // (hard-won) download is inside; small leftovers are removed.
    if (ok || !(await hasBigFile(work))) await rm(work, { recursive: true, force: true });
    else log(`Kept the unfinished download in ${work} so it can be checked.`);
  } catch { /* temp files are safe to leave behind */ }
}

async function hasBigFile(dir) {
  const walk = async (d, depth) => {
    let names = [];
    try { names = await readdir(d, { withFileTypes: true }); } catch { return false; }
    for (const e of names) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 3 && (await walk(p, depth + 1))) return true; }
      else if ((await stat(p).catch(() => ({ size: 0 }))).size >= 200 * 1048576) return true;
    }
    return false;
  };
  return walk(dir, 0);
}

// When the app starts: a job that was running when the app was last closed is marked as
// interrupted (kept when it holds clips or the downloaded video, removed when it is empty),
// and small temp leftovers are cleared.
export async function recoverAfterRestart() {
  for (const job of await listJobs()) {
    if (job.status !== 'running') continue;
    const dir = path.join(job.path, 'job info');
    const meta = await readJson(path.join(dir, 'job.json'));
    const has = async (sub, test) => { try { return (await readdir(path.join(job.path, sub))).some(test); } catch { return false; } };
    const worth = (await has('clips', (f) => /\.mp4$/i.test(f))) || (await has('downloads', (f) => f.endsWith('.mp4')));
    if (!worth) { await rm(job.path, { recursive: true, force: true }); continue; }
    const message = 'FAILED: the app was closed before this job finished. Start it again — the saved video is reused.';
    await appendText(path.join(dir, 'log.txt'), `\n${nowLocal()}  ${message}\n`);
    if (meta) await writeJson(path.join(dir, 'job.json'), { ...meta, status: 'error', phase: 'error', error: message });
  }
  let stale = [];
  try { stale = await readdir(WORK_DIR, { withFileTypes: true }); } catch { return; }
  for (const d of stale) {
    if (!d.isDirectory()) continue;
    const dir = path.join(WORK_DIR, d.name);
    if (!(await hasBigFile(dir))) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
