import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickMoments, planWindows, splitLines, quietPart, WINDOW_CHARS, MAX_PER_CALL } from '../lib/moments.mjs';
import { makeSegments, fakeMomentLlm, assertInOrder } from './helpers.mjs';

const run = (opts) => pickMoments({ videoTitle: 'GTA 6 - ALL ENDINGS', minLen: 20, maxLen: 60, ...opts });

test('how the transcript is split and how much is asked per call', () => {
  assert.deepEqual(planWindows(5000, 1, 60), { count: 1, perWindow: 3 });          // short video, one clip
  assert.deepEqual(planWindows(12000, 40, 700), { count: 5, perWindow: MAX_PER_CALL }); // 40 clips need more than one call
  assert.deepEqual(planWindows(61000, 5, 720), { count: 5, perWindow: 3 });        // long transcript: five calls of ~12k characters
  assert.deepEqual(planWindows(5000, 40, 10), { count: 5, perWindow: MAX_PER_CALL });
  assert.deepEqual(planWindows(5000, 40, 3), { count: 3, perWindow: MAX_PER_CALL }); // never more parts than lines
  assert.deepEqual(planWindows(90000, 200, 3000), { count: 25, perWindow: MAX_PER_CALL }); // the maximum (200 clips) stays possible
  assert.equal(WINDOW_CHARS, 15000);
});

test('lines are split into neighbouring parts of about equal length', () => {
  const lines = Array.from({ length: 30 }, (_, i) => ({ t: i * 10, text: 'x'.repeat(20) }));
  const parts = splitLines(lines, 3);
  assert.equal(parts.length, 3);
  assert.deepEqual(parts.flat(), lines); // nothing lost, nothing repeated, original order
  assert.ok(parts.every((p) => p.length >= 9 && p.length <= 11));
  assert.equal(splitLines(lines, 1).length, 1);
  assert.deepEqual(splitLines([], 3), []);
});

test('a part with almost no speech is quiet only next to parts with real speech', () => {
  assert.equal(quietPart(10, 5000, 5), true);
  assert.equal(quietPart(10, 5000, 1), false); // a single quiet part is all the video has: do not skip it
  assert.equal(quietPart(10, 100, 5), false);  // the whole video has little speech
  assert.equal(quietPart(300, 5000, 5), false);
});

test('exactly the number of clips asked for is returned, in time order, when enough moments exist', async () => {
  const { llm, calls } = fakeMomentLlm();
  const r = await run({ segments: makeSegments(3600), duration: 3600, wanted: 40, llm });
  assert.equal(r.made, 40);
  assert.equal(r.clips.length, 40);
  assert.equal(r.notice, '');
  assertInOrder(r.clips);
  for (const c of r.clips) {
    assert.ok(c.end - c.start >= 20 && c.end - c.start <= 60);
    assert.ok(c.start >= 0 && c.end <= 3600);
  }
  assert.equal(r.stats.parts, 5);
  assert.ok(calls.length <= 6); // one question per part plus one final choosing step
});

test('one clip from a short video', async () => {
  const { llm } = fakeMomentLlm();
  const r = await run({ segments: makeSegments(300), duration: 300, wanted: 1, llm });
  assert.equal(r.made, 1);
  assertInOrder(r.clips);
});

test('asking for more clips than the video can hold is capped and explained', async () => {
  const { llm } = fakeMomentLlm();
  const r = await run({ segments: makeSegments(100), duration: 100, wanted: 40, llm });
  assert.ok(r.made <= 5); // 100 seconds fit at most five clips of 20+ seconds
  assert.equal(r.requested, 40);
  assert.match(r.notice, /You asked for 40 clips/);
  assert.match(r.notice, /at most 5 separate clips of 20 or more seconds/);
});

test('while clips are missing the AI is asked again, until the number is reached', async () => {
  const segments = makeSegments(1800);
  let call = 0;
  const llm = async (user) => {
    if (/Choose the (\d+) best/.test(user)) return JSON.stringify({ pick: Array.from({ length: 5 }, (_, i) => i) });
    const [, lo] = user.match(/between (\d+) and (\d+)/).map(Number);
    call++;
    const first = call <= 3; // first round: one thin moment per part; second round: two new ones per part
    const n = first ? 1 : 2;
    const base = lo + (first ? 10 : 50);
    return JSON.stringify({ clips: Array.from({ length: n }, (_, k) => ({ start_s: base + k * 60, end_s: base + k * 60 + 30, score: 7 })) });
  };
  const r = await run({ segments, duration: 1800, wanted: 5, llm });
  assert.equal(r.made, 5);
  assert.equal(r.notice, '');
  assert.equal(r.stats.rounds, 2);
  assert.equal(call, 6); // three parts in round one, three more in round two
  assertInOrder(r.clips);
});

test('when the video really has no more moments, the shortfall is explained — not hidden', async () => {
  const { llm } = fakeMomentLlm({ perCall: () => 2 }); // always the same two moments per part
  const r = await run({ segments: makeSegments(900), duration: 900, wanted: 6, llm });
  assert.ok(r.made < 6);
  assert.match(r.notice, /You asked for 6 clips — \d+ were made\./);
  assert.match(r.notice, /could not find more separate moments/);
});

test('moments that are out of range, broken, or where nothing is said are dropped', async () => {
  const segments = [...makeSegments(120), ...makeSegments(120).map((s) => ({ ...s, start: s.start + 200, end: s.end + 200 }))]; // 120–200 s has no speech
  const bad = async (user) => {
    const [, lo, hi] = user.match(/between (\d+) and (\d+)/).map(Number);
    return JSON.stringify({ clips: [
      { start_s: 130, end_s: 160, score: 9 },      // in the silent gap: nothing is said
      { start_s: hi + 500, end_s: hi + 540 },      // outside this part
      { start_s: 'x', end_s: 40 },                 // not a number
      { start_s: lo + 30, end_s: lo + 20 },        // ends before it starts
      { start_s: lo + 10, end_s: lo + 45, reason: 'good one', score: 7 },
    ] });
  };
  const r = await run({ segments, duration: 3600, wanted: 3, llm: bad });
  assert.equal(r.made, 1);
  assert.equal(r.clips[0].reason, 'good one');
  assert.ok(r.clips[0].start < 120); // it is the only one inside real speech
});

test('clips never overlap; when moments touch, the better scored one survives', async () => {
  const overlap = async (user) => {
    const [, lo] = user.match(/between (\d+) and (\d+)/).map(Number);
    return JSON.stringify({ clips: [
      { start_s: lo + 10, end_s: lo + 50, score: 5 }, { start_s: lo + 20, end_s: lo + 60, score: 9 }, { start_s: lo + 40, end_s: lo + 80, score: 4 },
      { start_s: lo + 90, end_s: lo + 125, score: 6 }, { start_s: lo + 130, end_s: lo + 160, score: 3 },
    ] });
  };
  const r = await run({ segments: makeSegments(600), duration: 600, wanted: 5, llm: overlap });
  assert.deepEqual(r.clips.map((c) => [c.start, c.end, c.score]), [[20, 60, 9], [90, 125, 6], [130, 160, 3]]);
  assertInOrder(r.clips);
  assert.match(r.notice, /5 clips — 3 were made/);
});

test('the final choosing step follows the AI ranking', async () => {
  const { llm } = fakeMomentLlm();
  const ranked = async (user) => (/Choose the (\d+) best/.test(user) ? JSON.stringify({ pick: [2, 0] }) : llm(user));
  const r = await run({ segments: makeSegments(600), duration: 600, wanted: 2, llm: ranked });
  assert.deepEqual(r.clips.map((c) => c.start), [120, 360]); // candidates 0 and 2 of the four proposed, in time order
  // a useless ranking answer falls back to the highest scores without failing
  const junk = async (user) => (/Choose the (\d+) best/.test(user) ? 'not json at all' : llm(user));
  const f = await run({ segments: makeSegments(600), duration: 600, wanted: 2, llm: junk });
  assert.equal(f.made, 2);
  assertInOrder(f.clips);
});

test('when the AI service fails for some parts, the shortfall says THAT — not "no more moments"', async () => {
  const { llm, calls } = fakeMomentLlm();
  const flaky = async (user) => {
    if (/from part 2 of 5\b/.test(user) || /from part 4 of 5\b/.test(user)) throw new Error('HTTP 429 rate limited');
    return llm(user);
  };
  const r = await run({ segments: makeSegments(3600), duration: 3600, wanted: 40, llm: flaky, log: () => {} });
  assert.ok(r.made < 40 && r.made >= 20);
  assert.equal(r.stats.failedParts, 2);
  assert.match(r.notice, /You asked for 40 clips — \d+ were made\./);
  assert.match(r.notice, /The AI service did not answer for 2 of 5 parts/);
  assert.doesNotMatch(r.notice, /could not find more/);
  assert.ok(calls.length >= 3);
});

test('if one part fails the others still give clips; if everything fails the error is passed on', async () => {
  const { llm } = fakeMomentLlm();
  let n = 0;
  const flaky = async (user) => { if (/Find (\d+)/.test(user) && (n++ === 0)) throw new Error('AI down'); return llm(user); };
  const logs = [];
  const r = await run({ segments: makeSegments(3600), duration: 3600, wanted: 16, llm: flaky, log: (m) => logs.push(m) });
  assert.ok(r.made > 0);
  assert.ok(logs.some((l) => l.includes('did not answer')));
  await assert.rejects(() => run({ segments: makeSegments(600), duration: 600, wanted: 3, llm: async () => { throw new Error('AI down'); } }), /AI down/);
});

test('a video with no usable speech gives a clear message instead of clips', async () => {
  const { llm } = fakeMomentLlm();
  const r = await run({ segments: [], duration: 600, wanted: 3, llm });
  assert.equal(r.made, 0);
  assert.match(r.notice, /No separate moments|nothing to judge/);
});
