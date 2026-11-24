import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wordsToSentences, cleanSegments, toLines, toSrt, transcriptText, parseWhisperWords, countWords } from '../lib/transcribe.mjs';
import { fmtTime, nowLocal } from '../lib/tools.mjs';

const seg = (start, end, text) => ({ start, end, text });
const line = (i, text = `Sentence number ${i} of the story about the plan.`) => seg(i * 5, i * 5 + 4, text);

test('word timings are joined into sentences that end at . ! ? or at a long pause', () => {
  const s = wordsToSentences([
    { start: 1, end: 1.4, text: 'I' }, { start: 1.4, end: 1.6, text: 'am' }, { start: 1.6, end: 2, text: 'here.' },
    { start: 5, end: 5.5, text: 'Then' }, { start: 5.5, end: 6, text: 'he' }, { start: 6, end: 6.5, text: 'left' },
    { start: 20, end: 20.5, text: 'Later' }, { start: 21, end: 21.2, text: 'again' },
  ]);
  assert.deepEqual(s, [
    { start: 1, end: 2, text: 'I am here.' },
    { start: 5, end: 6.5, text: 'Then he left' },
    { start: 20, end: 21.2, text: 'Later again' },
  ]);
});

test('a timing glitch (one word lasting minutes) cannot stretch a sentence', () => {
  const s = wordsToSentences([{ start: 18.2, end: 18.6, text: 'You' }, { start: 18.6, end: 296.7, text: 'okay?' }]);
  assert.deepEqual(s, [{ start: 18.2, end: 21.6, text: 'You okay?' }]);
  assert.deepEqual(wordsToSentences([{ start: 3, end: 3, text: 'Hi' }, { start: Number.NaN, end: 1, text: 'x' }, { start: 2, end: 9, text: '' }]), [{ start: 3, end: 3.3, text: 'Hi' }]);
});

test('a very long run of words without punctuation is split into blocks', () => {
  const words = Array.from({ length: 300 }, (_, i) => ({ start: i, end: i + 0.9, text: 'word' }));
  const s = wordsToSentences(words);
  assert.ok(s.length >= 6);
  assert.ok(s.every((x) => x.words === undefined));
  assert.equal(s.map((x) => x.text.split(' ').length).reduce((a, b) => a + b, 0), 300);
});

test('the same line repeated every few seconds is invented text and is removed', () => {
  const loop = Array.from({ length: 6 }, (_, i) => seg(3414 + i, 3415 + i, 'We are going to be a little bit more.'));
  const real = [line(0), ...loop, line(700)];
  assert.deepEqual(cleanSegments(real, 4000).map((s) => s.text), [line(0).text, line(700).text]);
  const few = [line(0), seg(5, 6, 'Yeah.'), seg(7, 8, 'Yeah.'), seg(9, 10, 'Yeah.'), line(700)];
  assert.equal(cleanSegments(few, 4000).length, 5); // three repeats are kept: real speech can repeat
});

test('known invented sign-off lines and sound tags are removed, real lines stay', () => {
  const kept = cleanSegments([line(0), seg(100, 103, 'Thank you for watching.'), seg(110, 140, '*music*'), seg(150, 152, '[Applause]'), seg(160, 162, '(engine)'), seg(170, 175, 'The engine starts and we drive away.')], 4000);
  assert.deepEqual(kept.map((s) => s.text), [line(0).text, 'The engine starts and we drive away.']);
});

test('lines that drifted into another language are removed when they are a small minority', () => {
  const english = Array.from({ length: 12 }, (_, i) => line(i));
  const german = [seg(70, 74, 'Welche Wahl hatten wir?'), seg(75, 80, 'Es ist eine Menge für das Schafhaus.'), seg(81, 84, 'Ja, aber woher hätten sie?')];
  assert.deepEqual(cleanSegments([...english, ...german], 4000).map((s) => s.text), english.map((s) => s.text));
  // but never when the other language is most of the video, or when there is too little to judge
  const mostly = [...german, ...german.map((g, i) => ({ ...g, start: g.start + 100 + i * 10, end: g.end + 100 + i * 10 })), line(700), line(701)];
  assert.equal(cleanSegments(mostly, 4000).length, mostly.length);
  assert.equal(cleanSegments([line(0), ...german], 4000).length, 4);
  assert.equal(cleanSegments([line(0), seg(5, 7, 'I am going to Paris next week with my friends there.')], 4000).length, 2); // English words that look foreign are kept
});

test('impossible timings and blank lines are removed, the end is capped at the video length', () => {
  const c = cleanSegments([seg(10, 999, 'Line one.'), seg(299, 305, 'Near the end.'), seg(310, 320, 'Beyond the end.'), seg(20, 22, '   '), seg(Number.NaN, 5, 'bad')], 303);
  assert.deepEqual(c, [seg(10, 303, 'Line one.'), seg(299, 303, 'Near the end.')]);
  assert.deepEqual(cleanSegments('not a list', 10), []);
});

test('transcript text uses [MM:SS] and switches to [H:MM:SS] for videos of an hour or more', () => {
  assert.equal(transcriptText([line(0), line(1)]), '[00:00] Sentence number 0 of the story about the plan.\n[00:05] Sentence number 1 of the story about the plan.');
  assert.equal(transcriptText([line(0), seg(3420, 3424, 'Later.')]).split('\n')[1], '[57:00] Later.'); // under one hour: minutes only
  assert.equal(transcriptText([line(0), seg(3720, 3724, 'Later.')]).split('\n')[1], '[1:02:00] Later.');
});

test('lines group sentences that belong together (up to about 25 seconds)', () => {
  const l = toLines([seg(0, 3, 'One.'), seg(4, 6, 'Two.'), seg(40, 43, 'Three.'), seg(44, 46, 'Four.')]);
  assert.deepEqual(l, [{ t: 0, text: 'One. Two.' }, { t: 40, text: 'Three. Four.' }]);
});

test('the SRT file has the standard format', () => {
  const srt = toSrt([seg(1, 2.5, 'Hello there.'), seg(3725, 3726, 'Later')]);
  assert.equal(srt, '1\n00:00:01,000 --> 00:00:02,500\nHello there.\n\n2\n01:02:05,000 --> 01:02:06,000\nLater\n');
});

test('whisper word output is read with its chunk offset', () => {
  assert.deepEqual(parseWhisperWords({ transcription: [{ offsets: { from: 1000, to: 2500 }, text: ' Hello' }, { offsets: { from: 2500, to: 2600 }, text: '  ' }] }, 1500), [{ start: 1501, end: 1502.5, text: 'Hello' }]);
  assert.deepEqual(parseWhisperWords({ transcription: [{ offsets: { from: 1000, to: 2500 }, text: ' Hello' }] }), [{ start: 1, end: 2.5, text: 'Hello' }]);
  assert.deepEqual(parseWhisperWords(null), []);
});

test('word counting inside a time range', () => {
  const s = [seg(0, 5, 'one two three'), seg(10, 15, 'four five'), seg(50, 55, 'six')];
  assert.equal(countWords(s), 6);
  assert.equal(countWords(s, 8, 20), 2);
  assert.equal(countWords(s, 100, 200), 0);
});

test('time helpers', () => {
  assert.equal(fmtTime(83), '01:23');
  assert.equal(fmtTime(3725), '1:02:05');
  assert.equal(fmtTime(59.7), '01:00');
  assert.equal(fmtTime(-3), '00:00');
  assert.match(nowLocal(new Date(2026, 10, 25, 2, 5, 9)), /^2026-11-25 02:05:09$/);
});
