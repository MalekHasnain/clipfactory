// Everything that talks to yt-dlp, ffmpeg and ffprobe: reading video facts, downloads and cutting.
import { mkdir, readdir, readFile, rename, rm, stat, link, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { tool, run, runCapture, sleep } from './tools.mjs';

export const VIDEO_RE = /\.(mp4|mov|mkv|flv|ts|m4v|webm|avi)$/i;
export const YOUTUBE_RE = /^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i;
// Tallest picture (in lines) that may be downloaded. A Shorts picture is 1080×1920, so a zoomed
// vertical clip from a 1080p video is upscaled (soft) — 1440p or 2160p (4K) keeps it sharp.
export const QUALITIES = [2160, 1440, 1080, 720, 480];
export const DEFAULT_QUALITY = 720; // the owner's choice (2026-11-25): 720p is fine — small, fast downloads
// How a clip's picture is shaped. A Short is a VERTICAL video (1080×1920):
//   'fill'      — zoomed so the picture fills the whole phone screen (middle of the picture)
//   'blur'      — the whole picture sharp in the middle, over a blurred copy of itself
//   'landscape' — the original wide picture
export const LAYOUTS = ['fill', 'blur', 'landscape'];
export const DEFAULT_LAYOUT = 'blur'; // the owner's choice (2026-11-25): the whole picture stays sharp at any quality
export const SHORT = { width: 1080, height: 1920 };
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

// Length, picture size and sound format of any video file. The picture size is the one that is
// SHOWN: a phone video can be stored sideways, with a note that turns it a quarter turn.
export async function probeFile(file) {
  const parse = (r) => { try { return JSON.parse(r.out); } catch { return null; } };
  // the turn note lives in the stream's side data (new files) or its "rotate" tag (old files)
  let r = await runCapture(tool('ffprobe'), ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height:stream_tags=rotate:stream_side_data=rotation', '-of', 'json', file]);
  let p = parse(r);
  if (r.code !== 0 || !(Number(p?.format?.duration) > 0)) { // an older ffprobe that does not know these entries
    r = await runCapture(tool('ffprobe'), ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height', '-of', 'json', file]);
    p = parse(r);
  }
  const duration = Number(p?.format?.duration) || 0;
  if (r.code !== 0 || !(duration > 0)) throw new Error('Could not read this file — it may be damaged or still recording.');
  const video = (p.streams || []).find((s) => s.codec_type === 'video') || {};
  const audio = (p.streams || []).find((s) => s.codec_type === 'audio') || {};
  const turn = Number(video.side_data_list?.find((d) => d && d.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0);
  const quarterTurns = Math.abs(Math.round(turn / 90)) % 2;
  const [width, height] = quarterTurns === 1 ? [video.height, video.width] : [video.width, video.height]; // turned sideways: shown the other way round
  return { duration, width: width || 0, height: height || 0, audioCodec: audio.codec_name || '' };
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

// The ffmpeg picture filter that turns a source frame into the wanted format
// (null = leave the picture as it is). A filter that reads the picture twice (it has "[bg]")
// must be given to ffmpeg as a "complex" filter — see cutLocal.
export function pictureFilter(layout, dims, quality) {
  const { width: W, height: H } = SHORT;
  if (layout === 'landscape') {
    // the picture is not enlarged; bigger ones are brought down to the chosen quality (a portrait video by its width)
    if (dims.width >= dims.height) return dims.height > quality ? `scale=-2:${quality}` : null;
    return dims.width > quality ? `scale=${quality}:-2` : null;
  }
  if (layout === 'fill') return `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
  if (layout === 'blur') {
    // bg = the frame enlarged to cover the whole vertical picture and blurred; fg = the whole frame, sharp
    return `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=luma_radius=24:luma_power=2:chroma_radius=12:chroma_power=2[bg];` +
      `[0:v]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2[v]`;
  }
  throw new Error(`Unknown clip format "${layout}". Choose: ${LAYOUTS.join(', ')}.`);
}

// The picture size of a finished clip.
export function outputSize(layout, dims, quality) {
  if (layout === 'fill' || layout === 'blur') return { ...SHORT };
  if (dims.width >= dims.height) return { width: Math.round((dims.width * Math.min(1, quality / dims.height)) / 2) * 2, height: Math.min(dims.height, quality) };
  return { width: Math.min(dims.width, quality), height: Math.round((dims.height * Math.min(1, quality / dims.width)) / 2) * 2 };
}

// Download the whole video once (best picture up to the chosen quality; ordinary MP4 when possible).
// Returns the downloaded file inside `work`. Progress is reported through setPhase.
export async function downloadVideo({ url, quality, cookieArgs, work, setPhase }) {
  setPhase('downloading video 0%');
  // up to 1080p ordinary H.264 MP4 is preferred (plays everywhere); above that YouTube has only AV1/VP9
  const pick = quality <= 1080
    ? ['-f', `bv*[height<=${quality}][ext=mp4][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=${quality}]+ba/b[height<=${quality}]/b`]
    : ['-f', `bv*[height<=${quality}]+ba/b[height<=${quality}]/b`, '-S', `res:${quality}`];
  await run(tool('yt-dlp'), [
    ...pick,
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

// Cut a clip out of a video file on this disk: frame-exact, shaped into the wanted format.
export async function cutLocal({ quality, layout = DEFAULT_LAYOUT }, sourceFile, dims, clip, out) {
  const vf = pictureFilter(layout, dims, quality);
  // a filter that uses the picture twice (blurred background) goes in as a complex filter with a labelled result
  const picture = vf?.includes('[bg]')
    ? ['-filter_complex', vf, '-map', '[v]', '-map', '0:a:0?']
    : ['-map', '0:v:0', '-map', '0:a:0?', ...(vf ? ['-vf', vf] : [])];
  const tmp = `${out}.tmp.mp4`;
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-ss', clip.start.toFixed(2), '-to', clip.end.toFixed(2), '-i', sourceFile, ...picture,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', tmp];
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
// Tries an exact cut first; if the video refuses that, it falls back to cutting at the nearest
// keyframe. The piece is then shaped into the wanted format like any other clip.
export async function cutSection({ quality, layout = DEFAULT_LAYOUT, url }, clip, out, work, i, cookieArgs) {
  const pattern = path.join(work, `cut-${i}.%(ext)s`);
  const tall = quality > 1080 ? ['-S', `res:${quality}`] : [];
  const attempt = (precise) => run(tool('yt-dlp'), [
    '--download-sections', `*${clip.start.toFixed(1)}-${clip.end.toFixed(1)}`,
    '-f', `bv*[height<=${quality}]+ba/b[height<=${quality}]/b`, ...tall,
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
  try {
    const piece = await probeFile(src);
    if (!piece.width) throw new Error('The clip download has no picture.');
    await cutLocal({ quality, layout }, src, piece, { start: 0, end: piece.duration }, out);
  } finally {
    await rm(src, { force: true }).catch(() => {});
  }
}

// One picture from a video, as JPEG data ready for the AI (null when it cannot be read).
export async function grabFrame(sourceFile, at, file) {
  await run(tool('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', '-ss', at.toFixed(2), '-i', sourceFile, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '5', file]);
  return readFile(file);
}
