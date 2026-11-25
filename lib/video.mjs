// Everything that talks to yt-dlp, ffmpeg and ffprobe: reading video facts, downloads and cutting.
import { mkdir, readdir, readFile, rename, rm, stat, link, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { tool, run, runCapture, sleep } from './tools.mjs';

export const VIDEO_RE = /\.(mp4|mov|mkv|flv|ts|m4v|webm|avi)$/i;
export const YOUTUBE_RE = /^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i;
export const QUALITIES = [1080, 720, 480];
const PLAYABLE_AUDIO = new Set(['aac', 'mp3', 'ac3', 'eac3']);

export const mbOf = async (file) => Math.round((await stat(file)).size / 1048576);
const downloadPct = (line) => String(line).match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
// yt-dlp's download lines → "downloading video 37%" so the screen never looks frozen
const progress = (setPhase, what) => (line) => { const m = downloadPct(line); if (m) setPhase(`downloading ${what} ${Math.min(99, Math.floor(Number(m[1])))}%`); };

// Facts of a YouTube video (title, length, description…), or a clear error.
export async function youTubeInfo(url, cookieArgs) {
  const r = await runCapture(tool('yt-dlp'), ['-J', '--no-playlist', '--no-warnings', ...cookieArgs, url]);
  let info = null;
  try { info = JSON.parse(r.out); } catch { info = null; }
  if (!info || r.code !== 0) {
    const m = `${r.err}\n${r.out}`.match(/ERROR:\s*(.+)/);
    throw new Error(`Could not read this YouTube video. ${m ? m[1].slice(0, 160) : 'Check the link — it may be private or age-restricted.'}`);
  }
  return info;
}

// Length, picture size and sound format of any video file.
export async function probeFile(file) {
  const r = await runCapture(tool('ffprobe'), ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height', '-of', 'json', file]);
  let p = null;
  try { p = JSON.parse(r.out); } catch { p = null; }
  const duration = Number(p?.format?.duration) || 0;
  if (r.code !== 0 || !(duration > 0)) throw new Error('Could not read this file — it may be damaged or still recording.');
  const video = (p.streams || []).find((s) => s.codec_type === 'video') || {};
  const audio = (p.streams || []).find((s) => s.codec_type === 'audio') || {};
  return { duration, width: video.width || 0, height: video.height || 0, audioCodec: audio.codec_name || '' };
}

// A second name for the same file that uses no extra disk space (copied only when that is impossible).
export async function linkOrCopy(src, dst) {
  await mkdir(path.dirname(dst), { recursive: true });
  try { await link(src, dst); } catch { await copyFile(src, dst); }
}

// Sound formats that phones and QuickTime cannot play are changed to the universal one (video untouched).
export async function makePlayable(file, work) {
  const audio = (await probeFile(file)).audioCodec;
  if (!audio || PLAYABLE_AUDIO.has(audio)) return;
  await mkdir(work, { recursive: true });
  const fixed = path.join(work, 'fixed-audio.mp4');
  await run(tool('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', fixed]);
  await rename(fixed, file);
}

// Download the whole video once (best picture up to the chosen quality; ordinary MP4 when possible).
// Returns the downloaded file inside `work`. Progress is reported through setPhase.
export async function downloadVideo({ url, quality, cookieArgs, work, setPhase }) {
  setPhase('downloading video 0%');
  await run(tool('yt-dlp'), [
    '-f', `bv*[height<=${quality}][ext=mp4][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=${quality}]+ba/b[height<=${quality}]/b`,
    '--merge-output-format', 'mp4', '--no-playlist', '--retries', '10', '--fragment-retries', '10',
    '-o', path.join(work, 'full.%(ext)s'), ...cookieArgs, url,
  ], progress(setPhase, 'video'));
  const done = (await readdir(work)).find((f) => /^full(?:\.[^.]+)?\.(mp4|mkv|webm)$/.test(f));
  if (!done) throw new Error('The video download did not finish. Try again, or tick "Use Chrome cookies".');
  await makePlayable(path.join(work, done), work);
  return path.join(work, done);
}

// Download only the sound track (used when the full video is not kept).
export async function downloadAudio({ url, cookieArgs, work, setPhase }) {
  setPhase('downloading audio 0%');
  await run(tool('yt-dlp'), ['-f', 'ba[ext=m4a]/bestaudio', '--no-playlist', '-o', path.join(work, 'audio.%(ext)s'), ...cookieArgs, url], progress(setPhase, 'audio'));
  const a = (await readdir(work)).find((f) => /^audio\.[a-z0-9]+$/.test(f));
  if (!a) throw new Error('The audio download did not finish. Try again, or tick "Use Chrome cookies".');
  return path.join(work, a);
}

// Cut a clip out of a video file on this disk: frame-exact; bigger pictures are brought down to the quality.
export async function cutLocal({ quality }, sourceFile, dims, clip, out) {
  let vf = null;
  if (dims.width >= dims.height) { if (dims.height > quality) vf = `scale=-2:${quality}`; }
  else if (dims.width > quality) vf = `${quality}:-2`;
  const tmp = `${out}.tmp.mp4`;
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-ss', clip.start.toFixed(2), '-to', clip.end.toFixed(2), '-i', sourceFile, '-map', '0:v:0', '-map', '0:a:0?',
    ...(vf ? ['-vf', vf] : []), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', tmp];
  let last;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await run(tool('ffmpeg'), args);
      await rename(tmp, out);
      return;
    } catch (e) {
      last = e;
      await rm(tmp, { force: true }).catch(() => {});
    }
  }
  throw last;
}

// Cut a clip by downloading only that piece from YouTube (used when the full video was not saved).
// Tries an exact cut first; if the video refuses that, it falls back to cutting at the nearest keyframe.
export async function cutSection({ quality, url }, clip, out, work, i, cookieArgs) {
  const pattern = path.join(work, `cut-${i}.%(ext)s`);
  const attempt = (precise) => run(tool('yt-dlp'), [
    '--download-sections', `*${clip.start.toFixed(1)}-${clip.end.toFixed(1)}`,
    '-f', `bv*[height<=${quality}]+ba/b[height<=${quality}]/b`,
    ...(precise ? ['--force-keyframes-at-cuts'] : []),
    '--merge-output-format', 'mp4', '--no-playlist', '--retries', '10', '--fragment-retries', '10',
    '-o', pattern, ...cookieArgs, url,
  ]);
  let last;
  for (const precise of [true, true, false]) {
    try { await attempt(precise); last = null; break; } catch (e) { last = e; await sleep(4000); }
  }
  if (last) throw last;
  const f = (await readdir(work)).find((x) => x.startsWith(`cut-${i}.`) && !/\.part$|\.ytdl$|Frag/.test(x));
  if (!f) throw new Error('The clip download did not produce a video.');
  const src = path.join(work, f);
  if (f.endsWith('.mp4')) { await rename(src, out); return; }
  await run(tool('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', '-c:a', 'aac', '-movflags', '+faststart', out]);
  await rm(src, { force: true });
}

// One picture from a video, as JPEG data ready for the AI (null when it cannot be read).
export async function grabFrame(sourceFile, at, file) {
  await run(tool('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', '-ss', at.toFixed(2), '-i', sourceFile, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '5', file]);
  return readFile(file);
}
