// Step 5 of a job — moments → keywords → titles → clips → upload packs.
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fmtTime } from './tools.mjs';
import { writeText } from './storage.mjs';
import { transcriptText } from './transcribe.mjs';
import { pickMoments } from './moments.mjs';
import { extractKeywords } from './keywords.mjs';
import { writeTitles } from './titleWriter.mjs';
import { packText, packCsv } from './packs.mjs';
import { lookAtQuietClips } from './vision.mjs';
import { readSubtitles } from './subtitles.mjs';
import { cutLocal, cutSection, probeFile, outputSize, SHORT } from './video.mjs';

const plural = (n) => (n === 1 ? '' : 's');
const secs = (ms) => `${Math.round((Date.now() - ms) / 1000)}s`;

export async function makeClips(ctx) {
  const { j, log, setPhase, work, cookieArgs, sourceFile, segments } = ctx;
  const clipsDir = path.join(j.folder, 'clips');
  const packDir = path.join(j.folder, 'upload pack');

  setPhase('finding the best moments');
  log('Finding the best moments…');
  let t0 = Date.now();
  const picked = await pickMoments({ videoTitle: j.title, segments, duration: j.duration, wanted: j.clipsWanted, requested: j.clipsRequested, minLen: j.minLen, maxLen: j.maxLen, log, setPhase, llm: ctx.llm });
  if (!picked.clips.length) throw new Error(picked.notice || 'The AI found no usable moments in the speech of this video.');
  j.notice = picked.notice; // shown on screen: e.g. "You asked for 40 clips — 12 were made." and why
  log(`${picked.made} moment${plural(picked.made)} chosen in ${secs(t0)} (asked: ${picked.requested}).`);
  if (picked.notice) log('NOTE: ' + picked.notice);

  setPhase('finding keywords');
  log('Finding the main keywords from the video title…');
  // a local recording often has only a date as its name: then the owner's keyword is used, or the topic is read from what is said
  const forKeywords = j.topic || j.title;
  const keywords = await extractKeywords({
    videoTitle: forKeywords, description: j.description, tags: j.tags, log,
    context: j.source === 'local' && !j.topic ? transcriptText(segments).slice(0, 700) : '',
    llm: ctx.llm,
  });
  log(keywords.main ? `Main keyword: "${keywords.main}"${keywords.focus.length ? ` — also: ${keywords.focus.join(', ')}` : ''}.` : 'No main keyword found for this video — titles are written from the clip text alone.');
  j.keywords = keywords;
  const clips = picked.clips.map((m) => ({
    ...m,
    text: segments.filter((s) => s.end > m.start - 3 && s.start < m.end + 3).map((s) => s.text).join(' ').slice(0, 600),
    visual: null,
  }));
  // the exact words written in the picture (many game videos carry their own subtitles) — more reliable than heard text
  if (j.vision && sourceFile) {
    setPhase('reading on-screen subtitles');
    log('Reading the on-screen subtitles of the clips…');
    const subtitles = await readSubtitles({ sourceFile, clips, work, language: j.language, log, setPhase });
    clips.forEach((c, i) => { c.subtitles = subtitles[i]?.text || null; });
  } else if (j.vision) {
    log('Note: without the saved full video the on-screen subtitles cannot be read — titles use the heard text.');
  } else {
    log('On-screen subtitles are off ("Look at the picture" is unticked) — titles use the heard text.');
  }
  if (j.vision && sourceFile) await lookAtQuietClips({ clips, segments, sourceFile, work, log, setPhase });
  if (j.vision && !sourceFile) log('Note: without the saved full video the AI cannot look at the picture of quiet clips either — tick "Save the full video in the job folder" for titles that fit what is on screen.');
  t0 = Date.now();
  setPhase('writing titles');
  log('Writing keyword titles, hook titles, descriptions and tags…');
  const titles = await writeTitles({ videoTitle: forKeywords, keywords, clips, log, setPhase, llm: ctx.llm });
  log(`Titles written for ${titles.length} clip${plural(titles.length)} in ${secs(t0)}.`);

  // A Short is a vertical video. A zoomed one keeps only the middle of the picture, so it has
  // to be enlarged when the video itself is low — that looks soft, and the owner is told.
  const FORMAT_NAMES = { fill: `vertical ${SHORT.width}×${SHORT.height}, zoomed to fill`, blur: `vertical ${SHORT.width}×${SHORT.height}, blurred background`, landscape: 'landscape (wide, as the original)' };
  log(`Clip format: ${FORMAT_NAMES[j.layout] || j.layout}.`);
  if (j.layout === 'fill' && sourceFile && ctx.dims.height < SHORT.height) {
    // said exactly as it is: whether a sharper copy of this video exists at all
    const best = j.bestHeight || 0;
    const soft = `Note: this video ${j.source === 'youtube' ? 'copy ' : ''}is only ${ctx.dims.height}p tall, so zoomed vertical clips look a little soft.`;
    log(best && best <= ctx.dims.height
      ? `${soft} It exists on YouTube only up to ${ctx.dims.height}p, so no sharper copy of it can be downloaded.`
      : j.source === 'youtube'
        ? `${soft} Sharper Shorts need a taller video — choose a higher "Video quality"${best ? ` (this video exists up to ${best}p)` : ''}.`
        : `${soft} Sharper Shorts need a taller video file.`); // a local recording has no "Video quality" choice
  }
  const expected = outputSize(j.layout, ctx.dims, j.quality);
  let failedCuts = 0;
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const t = titles[i];
    setPhase(`cutting clip ${i + 1}/${clips.length}`);
    log(`Cutting ${i + 1}/${clips.length}: "${t.title}" [${fmtTime(c.start)}–${fmtTime(c.end)}]`);
    const out = path.join(clipsDir, `${t.fileStem}.mp4`);
    let made = null;
    try {
      if (sourceFile) await cutLocal({ quality: j.quality, layout: j.layout }, sourceFile, ctx.dims, c, out);
      else await cutSection({ quality: j.quality, layout: j.layout, url: j.url }, c, out, work, i, cookieArgs);
      made = await probeFile(out);
      if (!made.width) throw new Error('The clip has no picture.');
      if (made.width !== expected.width || made.height !== expected.height) log(`  note: the clip is ${made.width}×${made.height} instead of ${expected.width}×${expected.height}.`);
      if (Math.abs(made.duration - (c.end - c.start)) > 1.5) log(`  note: the clip is ${made.duration.toFixed(1)}s long instead of ${(c.end - c.start).toFixed(1)}s (cut at the nearest keyframe).`);
    } catch (e) {
      failedCuts++;
      log(`  could not cut this clip: ${String(e.message).slice(0, 140)}`);
      await rm(out, { force: true }).catch(() => {});
      continue;
    }
    const item = {
      file: path.join('clips', `${t.fileStem}.mp4`), title: t.title, altTitles: t.altTitles, description: t.description, tags: t.tags, hashtags: t.hashtags,
      untitled: !!t.untitled, fallback: !!t.fallback, // fallback = the AI wrote no usable title; this is the clip's own words
      subtitles: c.subtitles || '',
      start: c.start, end: c.end, seconds: Math.round(c.end - c.start), said: c.text, visual: c.visual, reason: c.reason || '',
      layout: j.layout, width: made.width, height: made.height,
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
