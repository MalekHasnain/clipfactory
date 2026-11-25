// Steps 1–4 of a job: what is this video → the job folder → the video → the transcript.
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './config.mjs';
import { fmtTime } from './tools.mjs';
import { transcribe, transcriptText, toSrt, countWords, localWhisper } from './transcribe.mjs';
import { transcriptKey, loadCached, saveCached } from './transcriptStore.mjs';
import { nextJobNumber, jobFolderName, createJobFolders, findJobWithDownload, safeName, padNumber, writeText, writeJson } from './storage.mjs';
import { saveMeta } from './jobEnd.mjs';
import { VIDEO_RE, youTubeInfo, probeFile, linkOrCopy, downloadVideo, downloadAudio, mbOf } from './video.mjs';
import { maxClipsFor } from './clips.mjs';

// Step 1 — what is this video and how long is it?
export async function readInfo({ j, log, cookieArgs }) {
  j.phase = 'reading video info';
  log('Reading video info…');
  if (j.source === 'local') {
    const p = await probeFile(j.url);
    j.title = path.basename(j.url).replace(VIDEO_RE, '');
    j.duration = Math.round(p.duration);
    j.bestHeight = 0;
  } else {
    const info = await youTubeInfo(j.url, cookieArgs);
    if (info.is_live) throw new Error('This is a LIVE stream. Wait until it ends, then use the same link.');
    Object.assign(j, {
      title: String(info.title || 'video').replace(/\s+/g, ' ').trim(),
      duration: Math.round(info.duration || 0),
      videoId: info.id || null,
      description: String(info.description || '').slice(0, 1500),
      tags: Array.isArray(info.tags) ? info.tags.slice(0, 25) : [],
      // the tallest copy YouTube has of this video (0 when it cannot be read)
      bestHeight: Math.max(0, ...(Array.isArray(info.formats) ? info.formats : []).filter((f) => f && f.vcodec && f.vcodec !== 'none' && Number(f.height) > 0).map((f) => Number(f.height))),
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
export async function openJobFolder({ j, log }) {
  j.number = await nextJobNumber();
  j.folderName = jobFolderName(j.number, j.title);
  j.folder = path.join(DATA_DIR, j.folderName);
  await createJobFolders(j.folder);
  log(`Job folder: ${j.folder}`);
  await saveMeta(j);
}

// Step 3 — the video: a local file as it is, or the full YouTube download (saved in the job
// folder; reused when an earlier job already has this video). The job record is saved as soon
// as the download is in place, so a later job can reuse it even if this one is interrupted.
export async function getVideo(ctx) {
  const { j, log, setPhase, work, cookieArgs } = ctx;
  if (j.source === 'local') {
    ctx.sourceFile = j.url;
    ctx.dims = await probeFile(j.url);
    return;
  }
  const name = path.join('downloads', `${safeName(j.title, 120, 240)}.mp4`);
  const target = path.join(j.folder, name);
  // A saved copy is reused only when it is at least as tall as the best copy YouTube has up to
  // the chosen quality: a 720p copy cannot serve a 1080p request. (When the video itself exists
  // only in 720p, a 720p copy is the best there is — then nothing is downloaded again.)
  const wanted = Math.min(j.quality, j.bestHeight || j.quality);
  let lowHeight = 0;
  const unreadable = []; // saved copies that cannot be read any more (damaged): named, and not used
  const earlier = await findJobWithDownload(j.videoId, DATA_DIR, async (file, _meta, owner) => {
    const height = await probeFile(file).then((p) => p.height, () => { unreadable.push(`job ${padNumber(owner.number)} (${path.join(owner.folder, 'downloads', path.basename(file))})`); return -1; });
    if (height < 0) return false;
    if (height < wanted) lowHeight = Math.max(lowHeight, height);
    return height >= wanted;
  });
  if (earlier) {
    await linkOrCopy(earlier.file, target);
    ctx.sourceFile = target;
    ctx.dims = await probeFile(target);
    j.download = { file: name, sizeMB: await mbOf(target), reusedFrom: earlier.job.number };
    log(`Reusing the video saved in job ${padNumber(earlier.job.number)} — no new download.`);
    await saveMeta(j);
    return;
  }
  for (const where of unreadable) log(`The video saved in ${where} could not be read — it is ignored.`);
  if (!j.keepVideo) return;
  const low = lowHeight ? await findJobWithDownload(j.videoId) : null;
  if (low) log(`The copy saved in job ${padNumber(low.job.number)} is only ${lowHeight}p tall — lower than the ${wanted}p you chose — downloading a better copy once.`);
  log('Downloading the full video once (it is saved in the job folder)…');
  const t0 = Date.now();
  const file = await downloadVideo({ url: j.url, quality: j.quality, cookieArgs, work, setPhase });
  const dims = await probeFile(file);
  if (Math.abs(dims.duration - j.duration) > j.duration * 0.05 + 10) throw new Error('The downloaded video is shorter than expected — it may be damaged. Please run it again.');
  await rename(file, target);
  ctx.sourceFile = target;
  ctx.dims = dims;
  j.download = { file: name, sizeMB: await mbOf(target), seconds: Math.round((Date.now() - t0) / 1000), height: dims.height };
  log(`Video downloaded and saved: ${j.download.sizeMB} MB in ${j.download.seconds}s.`);
  await saveMeta(j); // the download is safe on disk: write it into the record now
}

// Step 4 — the transcript (saved from an earlier run when there is one in the asked language).
export async function getTranscript(ctx) {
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
    const r = await (ctx.transcribe || transcribe)({ sourceFile: audioSource, workDir: work, duration: j.duration, language: askedLanguage, log, setPhase });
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
