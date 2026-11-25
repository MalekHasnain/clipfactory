// On-screen subtitles: the pure part always; the real text reading on a Mac that has the Swift
// compiler (the helper program is built into the app folder — it is the app's own tool, no job
// folder, cache or key file is touched).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { subtitleLinesFromFrames, subtitleText, sameSubtitle, subtitleBoxes, visionLanguage, ensureOcrTool, readSubtitles, OCR_BINARY } from '../lib/subtitles.mjs';
import { makeTestVideo } from './helpers.mjs';

const frame = (lines) => ({ lines });
const box = (text, cx = 0.5, y = 0.18, w = 0.3, h = 0.03) => ({ text, x: cx - w / 2, y, w, h });

test('the same subtitle in neighbouring pictures becomes one line; slightly different readings keep the one seen most often', () => {
  const lines = subtitleLinesFromFrames([
    frame([box("Cellerica's all about health and wellness.")]),
    frame([box('Cellerica s all about health and wellness,')]),
    frame([box("Cellerica's all about health and wellness.")]),
    frame([]),
    frame([]),
    frame([box('Nice...')]),
    frame([]),
    frame([box('Come on, isn\'t this amazing?')]),
    frame([box("Comne on, isn't this amazing?")]),
    // what a video without dialogue subtitles shows at the bottom centre: a channel banner and stray fragments
    frame([box('•ENJOYING THE VIDEO? - @NPOUIOL SUBSCRIBE • LIKED')]),
    frame([box('ENDOYING THE VIDEO Temnaato SUBSCRIBE')]),
    frame([box('I LIKE')]),
    frame([box('RADI')]),
    frame([box('00:14.744')]),
  ], { start: 27, step: 0.5 });
  assert.deepEqual(lines, [
    { start: 27, end: 28.5, text: "Cellerica's all about health and wellness." },
    { start: 30.5, end: 31.5, text: "Come on, isn't this amazing?" },
  ]);
  // 'Nice...' is a real line but has one word: lines with less than two real words are left out, like the fragments of the banner
  assert.equal(subtitleText(lines), "[00:27] Cellerica's all about health and wellness.\n[00:31] Come on, isn't this amazing?"); // times are rounded to seconds
  assert.deepEqual(subtitleLinesFromFrames([]), []);
  assert.deepEqual(subtitleLinesFromFrames([frame([]), frame(null), { lines: 'broken' }]), []);
});

test('only text at the bottom centre counts: money counters, signs, button hints and plain numbers are ignored; two stacked lines are one subtitle', () => {
  const f = frame([
    { text: '$6,832', x: 0.91, y: 0.78, w: 0.05, h: 0.03 },
    { text: 'NO ALCOHOL', x: 0.62, y: 0.73, w: 0.06, h: 0.017 },
    { text: '00:14.744', x: 0.87, y: 0.06, w: 0.11, h: 0.05 },
    { text: 'PROVOKE', x: 0.92, y: 0.05, w: 0.06, h: 0.03 },
    { text: '20 80', x: 0.44, y: 0.12, w: 0.05, h: 0.02 },
    { text: 'Get in the car', x: 0.45, y: 0.06, w: 0.10, h: 0.025 },
    { text: 'Stupid', x: 0.44, y: 0.18, w: 0.05, h: 0.028 },
  ]);
  assert.deepEqual(subtitleBoxes(f).map((l) => l.text), ['Stupid', 'Get in the car']); // top line first
  assert.deepEqual(subtitleLinesFromFrames([f], { start: 8 }), [{ start: 8, end: 8.5, text: 'Stupid Get in the car' }]);
});

test('boxes typed from real pictures of a game video: the dialogue line is kept, the game\'s task text below it and signs in capitals are not', () => {
  const dialogue = (text, y = 0.18) => ({ text, x: 0.3, y, w: 0.4, h: 0.06 });
  const task = (text) => ({ text, x: 0.4, y: 0.06, w: 0.2, h: 0.055 }); // "Get in the car" — shown under the dialogue
  const frames = [
    frame([dialogue("Cellerica's all about health and wellness."), { text: 'CELLERICA CONFERENCE HALL B', x: 0.2, y: 0.3, w: 0.6, h: 0.05 }, task('Follow Andy')]),
    frame([dialogue("Cellerica's all about health and wellness."), task('Follow Andy')]),
    frame([dialogue('so this kind of stuff goes on all the time.'), task('Follow Andy')]),
    frame([dialogue('so this kind of stuff goes on all the time.'), task('Follow Andy')]),
    frame([dialogue('Come on, isn\'t this amazing?')]),
    frame([dialogue('Come on, isn\'t this amazing?'), task('Follow Andy')]),
  ];
  assert.deepEqual(subtitleLinesFromFrames(frames).map((l) => l.text), ["Cellerica's all about health and wellness.", 'so this kind of stuff goes on all the time.', "Come on, isn't this amazing?"]);
  // a second subtitle line above the first belongs to it; the task text under the dialogue stays the same for nine seconds and is left out
  const twoLines = [
    ...Array.from({ length: 5 }, () => frame([dialogue('Stupid', 0.3), dialogue('Get in the car', 0.18), task('Escape with Jason')])),
    ...Array.from({ length: 5 }, () => frame([dialogue("It's Leonida, baby."), task('Escape with Jason')])),
    ...Array.from({ length: 8 }, () => frame([dialogue('Look what the law chased in...'), task('Escape with Jason')])),
  ];
  assert.deepEqual(subtitleLinesFromFrames(twoLines).map((l) => l.text), ['Stupid Get in the car', "It's Leonida, baby.", 'Look what the law chased in...']);
  // without the baseline rule a task text that changes as often as dialogue would be joined to it — that is accepted noise
  const shortTasks = Array.from({ length: 4 }, (_, i) => frame([dialogue('Look what the law chased in...'), task(i % 2 ? 'Follow Andy' : 'Get in the car')]));
  assert.deepEqual(subtitleLinesFromFrames(shortTasks).map((l) => l.text), ['Look what the law chased in...']);
});

test('a flickering watermark above the dialogue is left out; a second subtitle line above it is kept', () => {
  const dialogue = (text, y = 0.18) => ({ text, x: 0.3, y, w: 0.4, h: 0.06 });
  const mark = (text) => ({ text, x: 0.42, y: 0.3, w: 0.16, h: 0.03 }); // "BEN-GUN": read differently in every picture
  const frames = [
    frame([dialogue("I'm not driving a minivan, Jay. C'mon."), mark('BEN GUN')]),
    frame([dialogue("I'm not driving a minivan, Jay. C'mon."), mark('BE GUN')]),
    frame([dialogue("I'm not driving a minivan, Jay. C'mon."), mark('BEN- UN')]),
    frame([dialogue("I'm not driving a minivan, Jay. C'mon."), mark('GUN BEI')]),
    frame([dialogue("I'm not driving a minivan, Jay. C'mon.")]),
    frame([dialogue('Yeah but, how would they have found out?'), mark('BEN GUN')]),
    frame([dialogue('Yeah but, how would they have found out?'), mark('BV6 29R')]),
    frame([dialogue('Yeah but, how would they have found out?'), mark('BEN')]),
  ];
  assert.deepEqual(subtitleLinesFromFrames(frames).map((l) => l.text), ["I'm not driving a minivan, Jay. C'mon.", 'Yeah but, how would they have found out?']);
  // a real second line appears and disappears together with the line under it
  const pair = [...Array.from({ length: 4 }, () => frame([dialogue('Stupid', 0.3), dialogue('Get in the car')])), ...Array.from({ length: 4 }, () => frame([dialogue('It\'s okay. It\'ll all be over soon.')]))];
  assert.deepEqual(subtitleLinesFromFrames(pair).map((l) => l.text), ['Stupid Get in the car', "It's okay. It'll all be over soon."]);
});

test('boxes typed from job 001, clip 2 — a watermark that is read in every picture, higher up than the dialogue, never decides where the subtitles are', () => {
  // from job 001, clip 2: 51 pictures; the dialogue sits lower than the watermark and is read less often
  const say = (text) => ({ text, x: 0.2, y: 0.18, w: 0.6, h: 0.03 });
  const mark = (text) => ({ text, x: 0.42, y: 0.54, w: 0.16, h: 0.03 });
  const marks = ['GUN', 'BEN-GUN', 'BEN', 'GUN', 'BE', 'N-GUN', 'BEI', ':N-GUN', 'BEN GUN', 'BEK', 'FGUN', 'BEN SUN', 'BÈi'];
  const said = [say("This life, with all the... noise. It's over."), say("This life, with all the... noise. It's over."), say('You ready for that? The boring shit?'), say('You ready for that? The boring shit?'), say("Raul said from here on out, it's just minivans and dirty diapers."), say('Yeah, no shit.'), say("Y'know, once we get this pardon..."), say('Everything changes.')];
  const frames = said.map((line, i) => frame([line, mark(marks[i]), { text: 'PROCEED', x: 0.9, y: 0.18, w: 0.08, h: 0.03 }]));
  assert.deepEqual(subtitleLinesFromFrames(frames).map((l) => l.text), ["This life, with all the... noise. It's over.", 'You ready for that? The boring shit?', "Raul said from here on out, it's just minivans and dirty diapers.", 'Yeah, no shit.', "Y'know, once we get this pardon...", 'Everything changes.']); // the dialogue, and not one letter of the watermark
  // nothing that is dialogue of its own → no subtitles at all (nothing is invented from fragments)
  assert.deepEqual(subtitleLinesFromFrames(marks.map((text) => frame([mark(text)]))), []);
});

test('a task text shown as often as the dialogue, under it, is the game\'s — also when it stays the same while the dialogue changes', () => {
  const say = (text) => ({ text, x: 0.25, y: 0.1, w: 0.5, h: 0.028 });
  const task = { text: 'Get in the car', x: 0.45, y: 0.03, w: 0.1, h: 0.025 };
  const frames = ['Hey, hey.', 'Hey, hey.', 'It\'s Leonida, baby.', 'It\'s Leonida, baby.', "Everybody thinks they're Jack fuckin' Howitzer.", 'Dirty, dope fiendin\' bums!', 'Dirty, dope fiendin\' bums!', 'Look what the law chased in...'].map((text) => frame([say(text), task]));
  assert.deepEqual(subtitleLinesFromFrames(frames).map((l) => l.text), ['Hey, hey.', "It's Leonida, baby.", "Everybody thinks they're Jack fuckin' Howitzer.", "Dirty, dope fiendin' bums!", 'Look what the law chased in...']);
});

test('the same line again after one unread picture is one subtitle; scripts written without spaces count their letters as words', () => {
  const say = (text) => ({ text, x: 0.25, y: 0.18, w: 0.5, h: 0.03 });
  const twice = [frame([say('You are lucky I didn\'t shoot you.')]), frame([say("You are lucky I didn't shoot you.")]), frame([]), frame([]), frame([say("You are lucky I didn't shoot you.")]), frame([say("You are lucky I didn't shoot you.")])];
  assert.deepEqual(subtitleLinesFromFrames(twice, { start: 20, step: 0.5 }), [{ start: 20, end: 23, text: "You are lucky I didn't shoot you." }]);
  assert.deepEqual(subtitleLinesFromFrames([frame([{ text: '你好，世界。', x: 0.4, y: 0.18, w: 0.2, h: 0.04 }])], { start: 1 }), [{ start: 1, end: 1.5, text: '你好，世界。' }]);
  // odd reader output is harmless: no place, a place that is not a number, a very long text
  const odd = frame([null, { text: 'Hello there friend' }, { text: 'Hello there friend', x: 'a', y: 'b', w: 1, h: 1 }, { text: 'word '.repeat(400), x: 0.3, y: 0.18, w: 0.4, h: 0.03 }]);
  assert.doesNotThrow(() => subtitleLinesFromFrames([odd]));
  assert.ok(subtitleLinesFromFrames([odd]).length <= 1);
  assert.doesNotThrow(() => subtitleLinesFromFrames([frame([say('Hello there friend')])], { start: 'x', step: NaN }));
});

test('text that stays on screen like a banner is not a subtitle', () => {
  const banner = Array.from({ length: 24 }, () => frame([box('Meet me at the docks')])) // 12 seconds of the same line: a banner
    .concat(Array.from({ length: 4 }, () => frame([box('Fine. See you there.')]))); // then two seconds of a real line
  assert.deepEqual(subtitleLinesFromFrames(banner, { step: 0.5 }), [{ start: 12, end: 14, text: 'Fine. See you there.' }]);
});

test('two different lines are never taken for the same subtitle, however short', () => {
  assert.equal(sameSubtitle("I don't like this", 'I do like this'), false);
  assert.equal(sameSubtitle("isn't this amazing", 'isn t this amazing'), true);
  assert.equal(sameSubtitle('Nice', 'Nice one'), false);
  assert.equal(sameSubtitle('Look what the law chased in...', 'Look what the law chased in'), true);
  assert.equal(sameSubtitle('', ''), false);
});

test('the text reader gets a language it knows, or detects one itself', () => {
  assert.equal(visionLanguage('en'), 'en-US');
  assert.equal(visionLanguage('pt-BR'), 'pt-BR');
  assert.equal(visionLanguage('ur'), null); // not in its list: it detects the language itself
  assert.equal(visionLanguage('auto'), null);
  assert.equal(visionLanguage(undefined), 'en-US');
});

const MAC = process.platform === 'darwin';
const needsMac = MAC ? false : 'reads text with the Mac\'s own recognition (the Vision framework)';
const HELPERS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers');
const sh = promisify(execFile);

test('the real text reader: built once, reads the subtitles of a real video and ignores pictures without any', { skip: needsMac, timeout: 400000 }, async (t) => {
  if (!(await ensureOcrTool({}))) { t.skip('this Mac has no Swift compiler, so the text reader cannot be built'); return; }
  const dir = await mkdtemp(path.join(tmpdir(), 'cf-subtitles-test-'));
  try {
    // two pictures, each with one line of text in the lower middle (drawn by the Mac — this ffmpeg cannot draw text)
    const maker = path.join(dir, 'make-text-picture');
    await sh('xcrun', ['swiftc', '-O', path.join(HELPERS, 'make-text-picture.swift'), '-o', maker]);
    const pics = [];
    for (const [i, line] of ['Get in the car', 'Look what the law chased in'].entries()) {
      pics.push(path.join(dir, `sub${i}.png`));
      await sh(maker, [line, pics[i]]);
    }
    // a real little video with those two "subtitles" in its first 8 seconds, and none after that
    const video = path.join(dir, 'with subtitles.mp4');
    await sh('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-loop', '1', '-i', pics[0], '-loop', '1', '-i', pics[1], '-t', '12',
      '-filter_complex', "[0:v][1:v]overlay=0:0:enable='between(t,1,3.5)'[a];[a][2:v]overlay=0:0:enable='between(t,4.5,7.5)'",
      '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', video]);
    const logs = [];
    const subs = await readSubtitles({ sourceFile: video, clips: [{ start: 0, end: 8 }, { start: 9, end: 11.5 }], work: dir, log: (m) => logs.push(m) });
    assert.deepEqual(subs[0].lines.map((l) => l.text), ['Get in the car', 'Look what the law chased in']);
    assert.ok(Math.abs(subs[0].lines[0].start - 1) <= 0.6 && Math.abs(subs[0].lines[1].start - 4.5) <= 0.6, JSON.stringify(subs[0].lines));
    assert.equal(subs[1], null); // that part of the video shows no subtitle
    assert.match(subs[0].text, /^\[00:01\] Get in the car\n\[00:0[45]\] Look what the law chased in$/);
    assert.deepEqual(logs, ['On-screen subtitles read for 1 of 2 clips (the exact words written in the picture).']);

    // a video without any subtitles: nothing is invented, and the rest is not read once the first clips show none
    const plain = await makeTestVideo(path.join(dir, 'plain.mp4'), { seconds: 12, width: 1280, height: 720, sound: null });
    const logs2 = [];
    const none = await readSubtitles({ sourceFile: plain, clips: [0, 3, 6, 9].map((t) => ({ start: t, end: t + 2.5 })), work: dir, log: (m) => logs2.push(m) });
    assert.deepEqual(none, [null, null, null, null]);
    assert.deepEqual(logs2, ['No on-screen subtitles in the first 3 clips, so the rest of the video was not read — titles use the heard text.']); // the 4th clip was not read
    // every clip read, nothing found; and clips that could not be read are said to be just that
    const logs3 = [];
    assert.deepEqual(await readSubtitles({ sourceFile: plain, clips: [{ start: 1, end: 3 }, { start: 5, end: 7 }], work: dir, log: (m) => logs3.push(m) }), [null, null]);
    assert.deepEqual(logs3, ['No on-screen subtitles found in this video — titles use the heard text.']);
    const logs4 = [];
    assert.deepEqual(await readSubtitles({ sourceFile: path.join(dir, 'not-there.mp4'), clips: [{ start: 1, end: 3 }], work: dir, log: (m) => logs4.push(m) }), [null]);
    assert.deepEqual(logs4, ['On-screen subtitles could not be read (1 of 1 clip failed) — titles use the heard text.']);
    assert.deepEqual((await readdir(dir)).filter((f) => f.startsWith('subtitles')), []); // the pictures are cleaned up
  } finally { await rm(dir, { recursive: true, force: true }); }
});
