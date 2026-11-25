// The pure part of on-screen subtitles: what the text reader saw in each picture → the subtitle
// lines of the clip. No files, no programs — covered by tests/subtitles.test.mjs.
//
// Many game videos carry their own subtitles at the bottom centre of the picture. They are the
// exact dialogue. Around them sit other texts that must not be taken for dialogue: the game's
// own task texts ("Get in the car"), channel banners ("SUBSCRIBE • LIKE"), signs in capitals,
// a flickering watermark, money and ammo counters. What tells them apart:
//   - place:      subtitles sit at the bottom centre;
//   - time:       dialogue changes every few seconds; a banner stands still;
//   - together:   a second subtitle line changes together with the line under it, while task
//                 texts and a watermark change on their own.
import { fmtTime } from './tools.mjs';

export const FRAMES_PER_SECOND = 2; // a subtitle line stays for two or three seconds: two pictures a second catch every line
const MAX_SIDE = 0.14; // how far the middle of a subtitle may be from the middle of the picture
const MAX_LINE_SECONDS = 8; // real subtitles change every few seconds; text that stays longer is a banner
// A channel's own banner at the bottom centre ("ENJOYING THE VIDEO? — SUBSCRIBE • LIKE") is no subtitle.
const PROMO = /subscri|\bsmash\b|\bhit (that|the) (like|bell)\b|thanks? (for|4) watching|turn on (the )?notifications|e[nj]+o?y\w* (the|this|my) vide|watch (my )?next|more videos|comment below/i;

const normal = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const hasWords = (s) => /\p{L}{2,}/u.test(normal(s)); // "00:14.744" or "20 80" (game counters) are no subtitle
// Scripts written without spaces (Chinese, Japanese, Thai…): every letter is a word of its own there.
const NO_SPACES = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Khmer}\p{sc=Lao}\p{sc=Myanmar}]/u;
const realWords = (s) => { const t = normal(s); return NO_SPACES.test(t) ? (t.match(/[\p{L}\p{N}]/gu) || []).length : (t.match(/[\p{L}\p{N}]{2,}/gu) || []).length; }; // "I LIKE" and "RADI" are fragments, not dialogue
// A box written in capitals is a sign or a logo in the scene ("CELLERICA CONFERENCE HALL"), not a subtitle line.
const mostlyCaps = (s) => { const letters = String(s).replace(/[^A-Za-z]/g, ''); return letters.length >= 4 && (letters.match(/[A-Z]/g) || []).length / letters.length >= 0.7; };

// How many single-letter changes turn one text into the other.
function changesBetween(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
// The same subtitle as the text reader saw it in two neighbouring pictures — it can differ by a
// letter or an apostrophe ("isn't" / "isn t"). Two different lines are never this close.
export const sameSubtitle = (a, b) => {
  const x = normal(a);
  const y = normal(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (Math.abs(x.length - y.length) > Math.max(x.length, y.length) * 0.3) return false; // clearly different lengths: no need to count
  return changesBetween(x, y) <= Math.min(2, Math.max(1, Math.round(Math.min(x.length, y.length) * 0.08)));
};

// The boxes of one picture that can be a subtitle: at the bottom centre, real words, no sign in capitals.
const candidateBoxes = (frame) => (Array.isArray(frame?.lines) ? frame.lines : [])
  .filter((l) => l && typeof l.text === 'string')
  .map((l) => ({ ...l, text: String(l.text).slice(0, 300), cx: Number(l.x) + Number(l.w) / 2 })) // a subtitle line is short; longer text is noise
  .filter((l) => Number.isFinite(l.cx) && Math.abs(l.cx - 0.5) <= MAX_SIDE && hasWords(l.text) && !mostlyCaps(l.text));

const placeOf = (y) => Math.round(Number(y) / 0.03) * 0.03; // the bottom edge of a box, coarsely
const textAt = (frame, place) => candidateBoxes(frame).filter((l) => placeOf(l.y) === place).map((l) => l.text)[0];

// Text that stays the same, in the same place, for a long time is not dialogue: the game's task
// texts and banners. Returns every picture's candidate boxes without those.
function withoutStandingText(frames, step) {
  const perFrame = frames.map((frame) => candidateBoxes(frame));
  const byPlace = new Map(); // place → every box found there, in time order
  perFrame.forEach((boxes, i) => boxes.forEach((l, k) => {
    if (!byPlace.has(placeOf(l.y))) byPlace.set(placeOf(l.y), []);
    byPlace.get(placeOf(l.y)).push({ i, k, text: l.text });
  }));
  const standing = new Set();
  for (const items of byPlace.values()) {
    let run = null; // the same text shown in one picture after the other at this place
    const close = () => {
      if (run && (run.last - run.first + 1) * step > MAX_LINE_SECONDS) for (const id of run.ids) standing.add(id);
      run = null;
    };
    for (const it of items) {
      if (run && it.i === run.last + 1 && sameSubtitle(run.text, it.text)) { run.last = it.i; run.ids.push(`${it.i}|${it.k}`); continue; }
      close();
      run = { text: it.text, first: it.i, last: it.i, ids: [`${it.i}|${it.k}`] };
    }
    close();
  }
  return perFrame.map((boxes, i) => ({ lines: boxes.filter((_, k) => !standing.has(`${i}|${k}`)) }));
}

// Does the text at place `a` change while the text at place `b` stays the same (at least twice)?
// Dialogue lines change together; the game's task texts and a flickering watermark change on their own.
function changesOnItsOwn(frames, a, b) {
  let times = 0;
  for (let i = 1; i < frames.length; i++) {
    const a0 = textAt(frames[i - 1], a); const a1 = textAt(frames[i], a); const b0 = textAt(frames[i - 1], b); const b1 = textAt(frames[i], b);
    const changed = (before, after) => (before || after) ? !(before && after && sameSubtitle(before, after)) : false; // nothing shown before and after is no change
    if (changed(a0, a1) && !changed(b0, b1)) times++;
  }
  return times >= 2;
}

// A box that is a dialogue line of its own: at least two real words and not written in capitals.
// (A single word can be the second line of a subtitle; capitals are a sign or a watermark.)
const isDialogueLine = (l) => realWords(l.text) >= 2 && !mostlyCaps(l.text);

// Where the dialogue of this clip sits: the place its boxes share most often (the baseline), and
// the places above it that are no dialogue (a watermark, a ticker). Only lines that are dialogue
// of their own decide the baseline — a watermark that is read in every picture never does.
function dialoguePlaces(frames) {
  const count = new Map();
  const everywhere = new Set(); // every place where any candidate box sits
  for (const frame of frames) for (const l of candidateBoxes(frame)) { everywhere.add(placeOf(l.y)); if (isDialogueLine(l)) count.set(placeOf(l.y), (count.get(placeOf(l.y)) || 0) + 1); }
  if (!count.size) return { baseline: Infinity, noisy: [] }; // no line here that is dialogue of its own: this clip shows no subtitles
  const most = Math.max(...count.values());
  const tied = [...count.keys()].filter((k) => count.get(k) >= most * 0.9).sort((a, b) => a - b); // the lowest place first
  let baseline = tied[0];
  // two places used about as often: a second subtitle line changes only together with the first;
  // when one of them ever changes on its own, the lower one is the game's task text
  for (let k = 1; k < tied.length; k++) {
    if (changesOnItsOwn(frames, baseline, tied[k]) || changesOnItsOwn(frames, tied[k], baseline)) baseline = tied[k];
    else break;
  }
  // above the dialogue: a place whose short text keeps changing on its own is a watermark or a ticker, not a second subtitle line
  const textsAt = (place) => frames.map((frame) => textAt(frame, place)).filter(Boolean);
  const noisy = [...everywhere].filter((place) => place > baseline && changesOnItsOwn(frames, place, baseline) && textsAt(place).filter((t) => realWords(t) < 3).length * 2 >= textsAt(place).length);
  return { baseline, noisy };
}

// The subtitle boxes of one picture: the dialogue line and a possible second line above it, top line first.
const subtitleBoxesAt = (frame, places) => candidateBoxes(frame)
  .filter((l) => !places || (placeOf(l.y) >= places.baseline - 0.015 && !places.noisy.includes(placeOf(l.y))))
  .sort((a, b) => Number(b.y) - Number(a.y));
export const subtitleBoxes = (frame) => subtitleBoxesAt(frame, null);
const textOf = (boxes) => boxes.map((l) => l.text.replace(/\s+/g, ' ').trim()).join(' ');

// `frames` = the text reader's answer for each picture, in time order; picture i was taken at
// `start + i * step` seconds. Neighbouring pictures with the same subtitle become one line.
export function subtitleLinesFromFrames(allFrames, { start = 0, step = 1 / FRAMES_PER_SECOND } = {}) {
  start = Number.isFinite(start) ? start : 0;
  step = Number.isFinite(step) && step > 0 ? step : 1 / FRAMES_PER_SECOND;
  const groups = [];
  const frames = withoutStandingText(allFrames, step);
  const places = dialoguePlaces(frames);
  frames.forEach((frame, i) => {
    const t = start + i * step;
    const text = textOf(subtitleBoxesAt(frame, places));
    if (!text) return;
    const last = groups.at(-1);
    // the same line again right away (one picture in between was not read): the same subtitle
    if (last && t - last.end <= Math.max(step * 1.5, 2) && sameSubtitle(last.variants[0], text)) { last.variants.push(text); last.end = t; return; }
    groups.push({ start: t, end: t, variants: [text] });
  });
  // of the slightly different readings of one line, the one seen most often is kept
  const lines = groups.map(({ start, end, variants }) => {
    const seen = new Map();
    for (const v of variants) seen.set(v, (seen.get(v) || 0) + 1);
    const text = [...seen.keys()].sort((a, b) => seen.get(b) - seen.get(a) || variants.indexOf(a) - variants.indexOf(b))[0];
    return { start, end: end + step, text };
  });
  // only real dialogue: no channel banner, no stray fragments, nothing that stays like a banner
  return lines.filter((l) => realWords(l.text) >= 2 && !PROMO.test(l.text) && l.end - l.start <= MAX_LINE_SECONDS);
}

// Subtitle lines as text for the title writer and the text pack: "[00:05] Get in the car", one line each.
export const subtitleText = (lines) => lines.map((l) => `[${fmtTime(l.start)}] ${l.text}`).join('\n');
