// Shared helpers for the automatic tests.
import assert from 'node:assert/strict';

// A fake transcript: one sentence every `step` seconds, full of words, for `seconds` seconds.
export function makeSegments(seconds, step = 5) {
  const out = [];
  for (let t = 0; t + step <= seconds; t += step) {
    out.push({ start: t, end: t + step - 0.5, text: `Line ${t} of the story where the characters argue about the plan and what happens next.` });
  }
  return out;
}

// A stand-in for the AI that answers the moment-finding and ranking questions from inside the prompt.
// `perCall` controls how many moments each question returns (default: as many as asked for).
export function fakeMomentLlm({ perCall } = {}) {
  const calls = [];
  const llm = async (user) => {
    calls.push(user);
    if (/Choose the (\d+) best/.test(user)) {
      const n = Number(user.match(/Choose the (\d+) best/)[1]);
      return JSON.stringify({ pick: Array.from({ length: n }, (_, i) => i) });
    }
    const asked = Number(user.match(/Find (\d+) of the BEST/)[1]);
    const [, lo, hi] = user.match(/between (\d+) and (\d+)/).map(Number);
    const n = perCall ? perCall(calls.length, asked) : asked;
    const step = Math.max(5, Math.floor((hi - lo) / (n + 1)));
    return JSON.stringify({ clips: Array.from({ length: n }, (_, k) => ({ start_s: lo + step * (k + 1), end_s: lo + step * (k + 1) + 30, reason: 'test moment', score: 8 })) });
  };
  return { llm, calls };
}

export function assertInOrder(clips) {
  for (let i = 1; i < clips.length; i++) assert.ok(clips[i].start >= clips[i - 1].end, `clip ${i} overlaps the one before it`);
}

// Run `fn` up to `tries` times (1s apart) until it is true, or fail with `message`.
export async function waitUntil(fn, { tries = 20, gap = 500, message = 'condition not met in time' } = {}) {
  for (let i = 0; i < tries; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, gap));
  }
  throw new Error(message);
}
