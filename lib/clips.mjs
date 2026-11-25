// Pure clip rules — no I/O, covered by automatic tests. All times are seconds.

export const MAX_CLIPS = 200;

const plural = (n) => (n === 1 ? '' : 's');

// How many non-overlapping clips of at least `minLen` seconds fit in a video.
export function maxClipsFor(duration, minLen) {
  if (!(duration > 0) || !(minLen > 0)) return 0;
  return Math.floor(duration / minLen);
}

// Turn a rough time range into a clean clip: it starts and ends on sentence edges taken from
// the transcript (when one is close by), and it respects the min/max length. Returns null when
// no valid clip can be made from this range.
export function snapClip(start, end, segments, duration, minLen, maxLen, tolerance = 10) {
  if (![start, end, duration, minLen, maxLen].every(Number.isFinite)) return null;
  const dur = Math.max(0, duration);
  if (start < 0 || start >= dur) return null;
  if (maxLen < minLen) maxLen = minLen;
  const list = Array.isArray(segments) ? segments : [];
  let s = start;
  let e = Math.min(Math.max(end, s), dur);
  if (e <= s) return null;

  // start: back to the beginning of the sentence being spoken…
  const inside = list.find((g) => g.end > s + 0.05 && g.start <= s);
  if (inside && s - inside.start <= tolerance && e - inside.start <= maxLen + tolerance) {
    s = Math.max(0, inside.start);
  } else if (!inside) {
    // …or forward to the next sentence when the range begins in a gap between sentences
    const next = list.find((g) => g.start > s);
    if (next && next.start - s <= tolerance && e - next.start >= minLen) s = next.start;
  }

  // end: on to the end of the sentence being spoken
  const outside = [...list].reverse().find((g) => g.start < e - 0.05 && g.end >= e);
  if (outside && outside.end - e <= tolerance && outside.end - s <= maxLen) e = outside.end;

  if (e - s > maxLen) {
    const fit = [...list].reverse().find((g) => g.end <= s + maxLen && g.end >= s + minLen);
    e = fit ? fit.end : s + maxLen;
  }
  e = Math.min(e, dur);
  if (e - s < minLen) {
    const grow = list.find((g) => g.end >= s + minLen && g.end <= s + maxLen && g.end <= dur);
    e = grow ? grow.end : Math.min(dur, s + minLen);
  }
  if (e - s < minLen - 0.01 || e > dur + 0.01) return null;
  return { start: Math.round(s * 1000) / 1000, end: Math.round(e * 1000) / 1000 };
}

// Keep the best clips (by `better`) and drop any that overlaps a kept one. Result is in time order.
export function removeOverlaps(clips, better = (a, b) => b.score - a.score) {
  const picked = [];
  for (const c of [...clips].sort(better)) {
    if (picked.some((p) => c.start < p.end && p.start < c.end)) continue;
    picked.push(c);
  }
  return picked.sort((a, b) => a.start - b.start);
}

// How many of the video's minutes have almost no speech (fewer than `minWords` spoken words in
// that minute). It is the honest reason when a video holds fewer talking moments than were asked.
export function countQuietMinutes(segments, duration, minWords = 5) {
  let quiet = 0;
  for (let t = 0; t < duration; t += 60) {
    const words = segments.filter((s) => s.start >= t && s.start < t + 60).reduce((n, s) => n + s.text.split(/\s+/).length, 0);
    if (words < minWords) quiet++;
  }
  return quiet;
}

// Plain-English explanation when fewer clips were made than asked for. The reason must be the
// true one: a failing AI service is not the same as a video without more moments.
export function shortfallNote(requested, made, limit, { minLen, quietParts = 0, parts = 0, failedParts = 0, quietMinutes = 0, minutes = 0 } = {}) {
  if (made >= requested) return '';
  const out = [`You asked for ${requested} clip${plural(requested)} — ${made} ${made === 1 ? 'was' : 'were'} made.`];
  if (requested > limit) out.push(`A video of this length can hold at most ${limit} separate clips of ${minLen} or more seconds.`);
  if (made < Math.min(requested, limit)) {
    if (failedParts > 0) {
      // the part may have been searched in an earlier round: "not fully searched" is what is known for sure
      out.push(`The AI service did not answer for ${failedParts} of ${parts} part${plural(failedParts)} of this video, so ${failedParts === 1 ? 'that part was not fully searched and a moment there may be missing' : 'those parts were not fully searched and moments there may be missing'} — start the job again to retry (the video and transcript are already saved).`);
    } else {
      if (quietParts > 0) out.push(`${quietParts} of ${parts} parts of this video have almost no speech (music or game sound only), so moments were picked only from the parts that do.`);
      out.push('The AI could not find more separate moments with speech worth clipping in this video.');
      if (quietMinutes > 0) out.push(`${quietMinutes} of ${minutes} minutes of this video ${quietMinutes === 1 ? 'has' : 'have'} almost no speech, so there is nothing to cut there.`);
    }
  }
  return out.join(' ');
}
