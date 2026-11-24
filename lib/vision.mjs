// "Looking" at quiet clips (little or no speech) so their titles still fit what is on screen.
// Needed for gameplay without commentary, where the transcript alone says almost nothing.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { hasZaiKey } from './config.mjs';
import { countWords } from './transcribe.mjs';
import { describeFrames } from './llm.mjs';
import { grabFrame } from './video.mjs';

export const MIN_WORDS_FOR_PICTURE = 30; // fewer spoken words than this in a clip → look at it

export async function lookAtQuietClips({ clips, segments, sourceFile, work, log = () => {}, setPhase = () => {} }) {
  if (!(await hasZaiKey())) return;
  const quiet = clips.filter((c) => countWords(segments, c.start, c.end) < MIN_WORDS_FOR_PICTURE);
  if (!quiet.length) return;
  log(`Looking at the picture of ${quiet.length} clip${quiet.length === 1 ? '' : 's'} with little speech, so their titles fit what is on screen…`);
  const framesDir = path.join(work, 'frames');
  await mkdir(framesDir, { recursive: true });
  let next = 0;
  let done = 0;
  // three clips are looked at at a time
  const worker = async () => {
    for (let i; (i = next++) < quiet.length;) {
      const c = quiet[i];
      const fractions = countWords(segments, c.start, c.end) < 8 ? [0.2, 0.7] : [0.5]; // almost silent clips get two frames
      const images = [];
      for (const f of fractions) {
        try {
          images.push((await grabFrame(sourceFile, c.start + (c.end - c.start) * f, path.join(framesDir, `f${i}-${f}.jpg`))).toString('base64'));
        } catch { /* a frame that cannot be read is simply skipped */ }
      }
      if (images.length) c.visual = await describeFrames(images, { log });
      done++;
      setPhase(`looking at clip pictures (${done}/${quiet.length})`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, quiet.length) }, worker));
  log(`Picture look-up done for ${quiet.filter((c) => c.visual).length} of ${quiet.length} clips.`);
}
