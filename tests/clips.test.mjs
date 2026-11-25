import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapClip, removeOverlaps, maxClipsFor, shortfallNote, countQuietMinutes, MAX_CLIPS } from '../lib/clips.mjs';

// Same shape as a real transcript: short sentences, a gap, later sentences.
const segs = [
  { start: 45.48, end: 50.42, text: 'A' }, { start: 50.42, end: 55.98, text: 'B' }, { start: 55.98, end: 57.1, text: 'C' },
  { start: 57.1, end: 62.52, text: 'D' }, { start: 62.52, end: 68.7, text: 'E' }, { start: 68.7, end: 71.98, text: 'F' },
  { start: 71.98, end: 78.3, text: 'G' },
  { start: 233.12, end: 238.72, text: 'H' }, { start: 238.72, end: 239.72, text: 'I' }, { start: 239.72, end: 246.06, text: 'J' },
  { start: 255.82, end: 260.3, text: 'K' },
];
const DUR = 303;

test('a clip starts and ends on sentence edges instead of mid-sentence', () => {
  assert.deepEqual(snapClip(46, 75, segs, DUR, 20, 60), { start: 45.48, end: 78.3 });
  assert.deepEqual(snapClip(234, 259, segs, DUR, 20, 60), { start: 233.12, end: 260.3 });
});

test('a clip that begins in a pause moves forward to the next sentence', () => {
  assert.deepEqual(snapClip(11, 20, [{ start: 12.36, end: 17.02, text: 'x' }], DUR, 5, 60), { start: 12.36, end: 20 });
});

test('a clip never gets longer than the maximum', () => {
  const c = snapClip(234, 330, segs, DUR, 20, 60);
  assert.ok(c.end - c.start <= 60);
  assert.deepEqual(c, { start: 233.12, end: 260.3 }); // pulled back to the last full sentence inside the limit
});

test('a clip that is too short grows to the minimum length', () => {
  assert.deepEqual(snapClip(100, 105, segs, DUR, 20, 60), { start: 100, end: 120 });
});

test('impossible ranges are rejected', () => {
  assert.equal(snapClip(300, 330, segs, DUR, 20, 60), null); // too close to the end to reach the minimum
  assert.equal(snapClip(-5, 20, segs, DUR, 20, 60), null);
  assert.equal(snapClip(10, 5, segs, DUR, 20, 60), null);
  assert.equal(snapClip(Number.NaN, 30, segs, DUR, 20, 60), null);
  assert.equal(snapClip(10, 30, undefined, DUR, 20, 60).start, 10); // no transcript: plain time limits still hold
});

test('overlapping clips: the better one is kept', () => {
  const kept = removeOverlaps([
    { start: 0, end: 30, score: 5 }, { start: 20, end: 50, score: 9 }, { start: 55, end: 80, score: 7 },
  ]);
  assert.deepEqual(kept.map((c) => [c.start, c.end]), [[20, 50], [55, 80]]);
  // a custom "better" order decides, e.g. the AI's ranking
  const ranked = removeOverlaps([{ start: 0, end: 30, rank: 0 }, { start: 20, end: 50, rank: 1 }], (a, b) => a.rank - b.rank);
  assert.deepEqual(ranked.map((c) => c.start), [0]);
});

test('how many clips fit in a video', () => {
  assert.equal(maxClipsFor(303, 20), 15);
  assert.equal(maxClipsFor(100, 30), 3);
  assert.equal(maxClipsFor(0, 20), 0);
  assert.equal(MAX_CLIPS, 200);
});

test('the shortfall message says what was asked, what was made and why', () => {
  const note = shortfallNote(40, 8, 15, { minLen: 20, quietParts: 2, parts: 5 });
  assert.match(note, /You asked for 40 clips — 8 were made\./);
  assert.match(note, /at most 15 separate clips of 20 or more seconds/);
  assert.match(note, /2 of 5 parts of this video have almost no speech/);
  assert.match(note, /could not find more separate moments/);
  assert.equal(shortfallNote(10, 10, 15, { minLen: 20 }), '');
  assert.match(shortfallNote(5, 1, 15, { minLen: 20 }), /1 was made/);
  const limitedOnly = shortfallNote(40, 15, 15, { minLen: 20 });
  assert.match(limitedOnly, /at most 15/);
  assert.doesNotMatch(limitedOnly, /could not find more/);
});

test('the shortfall message tells the TRUE reason: a failing AI service is not "no more moments"', () => {
  const failed = shortfallNote(40, 10, 217, { minLen: 20, parts: 5, failedParts: 2 });
  assert.match(failed, /You asked for 40 clips — 10 were made\./);
  assert.match(failed, /The AI service did not answer for 2 of 5 parts of this video/);
  assert.match(failed, /start the job again to retry/);
  assert.doesNotMatch(failed, /could not find more/); // that would be a guess, not a fact
  const one = shortfallNote(40, 10, 217, { minLen: 20, parts: 5, failedParts: 1 });
  assert.match(one, /did not answer for 1 of 5 part of this video, so that part was not fully searched and a moment there may be missing/); // it may have been searched in an earlier round
  assert.doesNotMatch(failed, /was not searched|were not searched/);
  assert.equal(shortfallNote(40, 40, 217, { minLen: 20, parts: 5, failedParts: 2 }), ''); // full count reached: nothing to explain
  assert.match(shortfallNote(40, 10, 217, { minLen: 20, parts: 5, failedParts: 0 }), /could not find more/);
});

test('when the video has minutes without speech, the message says how many — counted from the transcript', () => {
  const full = 'You asked for 6 clips — 5 were made. The AI could not find more separate moments with speech worth clipping in this video.';
  assert.equal(shortfallNote(6, 5, 28, { minLen: 20, quietMinutes: 0, minutes: 9 }), full);
  assert.equal(shortfallNote(6, 5, 28, { minLen: 20, quietMinutes: 6, minutes: 9 }), `${full} 6 of 9 minutes of this video have almost no speech, so there is nothing to cut there.`);
  assert.equal(shortfallNote(6, 5, 28, { minLen: 20, quietMinutes: 1, minutes: 9 }), `${full} 1 of 9 minutes of this video has almost no speech, so there is nothing to cut there.`);
  assert.equal(shortfallNote(6, 6, 28, { minLen: 20, quietMinutes: 6, minutes: 9 }), ''); // full count reached: nothing to explain

  // a 9-minute video with speech only here and there in its first minutes
  const spoken = [{ start: 6, end: 34, text: 'a b c d e f' }, { start: 34, end: 61, text: 'a b c d' }, { start: 120, end: 164, text: 'a b c d e f g' }, { start: 200, end: 204, text: 'a b c' }];
  assert.equal(countQuietMinutes(spoken, 561), 8); // minute 1 (no words), minute 3 (three words) and minutes 4 to 9 (none)
  assert.equal(countQuietMinutes(spoken, 561, 1), 7); // the limit can be set: here only minutes without a single word count
  assert.equal(countQuietMinutes([], 300), 5);
  assert.equal(countQuietMinutes([{ start: 0, end: 59, text: 'one two three four five' }], 60), 0); // five words is not "almost none"
});
