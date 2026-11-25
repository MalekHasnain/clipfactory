import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALT_TITLES, TITLE_RULES } from '../lib/titles.mjs';
import { fixItem, writeTitles } from '../lib/titleWriter.mjs';
import { packText, packCsv } from '../lib/packs.mjs';

const KW = { main: 'GTA 6 endings', focus: ['GTA 6 endings', 'true ending', 'Vice City'] };
const VIDEO = 'GTA 6 - ALL 15 ENDINGS (True, Good, Bad) | Grand Theft Auto VI 100%';
const clip = (n, extra = {}) => ({ start: 3420 + n * 70, end: 3480 + n * 70, text: `Clip ${n}: Jason and Lucia argue about the plan and decide to leave Vice City tonight.`, ...extra });

test('a usable AI title is shaped, keeps its own good spelling, and is the file name', () => {
  const f = fixItem({ title: 'GTA 6 Endings: Single Parent Promise' }, clip(0), KW, VIDEO, new Set());
  assert.equal(f.title, 'GTA 6 Endings - Single Parent Promise');
  assert.equal(f.fileStem, f.title);
  assert.equal(f.fallback, false);
  assert.equal(f.untitled, false);
});

test('a keyword sitting at the back is moved to the front', () => {
  const f = fixItem({ title: 'Every Ending Ranked In GTA 6' }, clip(0), { main: 'GTA 6', focus: [] }, VIDEO, new Set());
  assert.equal(f.title, 'GTA 6 - Every Ending Ranked');
});

test('titles too short to say anything are replaced by a plain title from the clip text', () => {
  const seen = new Set();
  for (const title of ['GTA 6 Endings', 'GTA 6 Endings: Scene', 'GTA 6 Endings: OK']) {
    const f = fixItem({ title }, clip(1), KW, VIDEO, seen);
    assert.equal(f.fallback, true, title);
    assert.match(f.title, /^GTA 6 Endings - Clip 1/);
    assert.ok(f.title.length <= TITLE_RULES.max);
  }
});

test('a clip with no speech and no picture gets a numbered placeholder and a note in its pack', () => {
  const quiet = clip(2, { text: '', visual: null, untitledNumber: 2 });
  const f = fixItem(undefined, quiet, KW, VIDEO, new Set());
  assert.equal(f.title, 'GTA 6 Endings - Moment 2');
  assert.equal(f.untitled, true);
  assert.match(packText(f, quiet, VIDEO), /NO AUTOMATIC TITLE/);
  const seen = fixItem({ title: 'A Car Speeds Down The Highway At Night' }, clip(3, { text: '', visual: 'A car speeds down the highway at night.' }), KW, VIDEO, new Set());
  assert.equal(seen.untitled, false); // the picture description is enough to write a title
  assert.equal(seen.title, 'GTA 6 Endings - A Car Speeds Down The Highway At Night');
});

test('hook titles: too short dropped, doubles dropped, keyword added, at most four', () => {
  const f = fixItem({
    title: 'GTA 6 Endings: Single Parent Promise',
    alt_titles: ['Heartbreak Or Hope?', 'Heartbreak Or Hope?', 'Sad', 'Every Single Path Listed', 'Tearful Goodbye', 'No Hope Left', 'One More'],
  }, clip(0), KW, VIDEO, new Set());
  assert.deepEqual(f.altTitles, ['GTA 6 Endings Heartbreak Or Hope?', 'GTA 6 Endings Every Single Path Listed', 'GTA 6 Endings Tearful Goodbye', 'GTA 6 Endings No Hope Left']);
});

test('description and tags: the main keyword is always first among the tags', () => {
  const many = Array.from({ length: 18 }, (_, i) => `gta 6 single ending moment ${i} of the story`);
  const f = fixItem({ title: 'GTA 6 Endings: Single Parent Promise', description: 'ab', tags: many }, clip(0), KW, VIDEO, new Set());
  assert.match(f.description, /^Clip from "GTA 6 - ALL 15 ENDINGS.* at 57:00-58:00\.$/);
  assert.equal(f.tags[0], 'gta 6 endings');
  assert.ok(f.tags.join(', ').length <= 480);
  assert.deepEqual(f.hashtags, ['#GTA6Endings', '#TrueEnding', '#ViceCity']);
});

test('one unreadable answer from the AI is asked again — it never decides the titles', async () => {
  const clips = Array.from({ length: 8 }, (_, i) => clip(i));
  let calls = 0;
  const logs = [];
  const items = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, llm: async (user) => {
    calls++;
    if (calls === 1) throw new Error('The AI returned unreadable output.');
    const numbers = [...user.matchAll(/^(\d+)\. \[/gm)].map((m) => Number(m[1]));
    return JSON.stringify({ clips: numbers.map((n) => ({ title: `GTA 6 Endings: Scene ${n} From The Endings`, alt_titles: ['GTA 6 Endings Other Angle'], description: `Scene ${n} shows the characters arguing about the plan.`, tags: ['gta 6'] })) });
  }, log: (m) => logs.push(m) });
  assert.equal(calls, 2); // the first answer was unreadable → asked once more
  assert.deepEqual(items.map((t) => t.title), Array.from({ length: 8 }, (_, i) => `GTA 6 Endings - Scene ${i + 1} From The Endings`));
  assert.ok(items.every((t) => !t.fallback && t.fileStem === t.title));
  assert.match(logs.join('\n'), /did not answer for clips 1-8 of 8 \(The AI returned unreadable output\.\) — asking once more…/);
  assert.doesNotMatch(logs.join('\n'), /using plain titles/);
});

test('no answer even after asking again → plain titles, and the log says so', async () => {
  const clips = Array.from({ length: 8 }, (_, i) => clip(i));
  let calls = 0;
  const logs = [];
  const items = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, llm: async () => { calls++; throw new Error('down'); }, log: (m) => logs.push(m) });
  assert.equal(calls, 2);
  assert.equal(items.length, 8);
  assert.ok(items.every((t) => t.fallback && /^GTA 6 Endings - Clip /.test(t.title)));
  assert.match(logs.join('\n'), /asking once more…[\s\S]*still did not answer[\s\S]*using plain titles/);
});

test('a plain title is built from the sentence that says the most — the picture when the speech says too little', () => {
  const fewWords = { start: 4271, end: 4300, text: 'Put the Law, Chase, Did.', visual: 'A man in a black tank top aims a pistol at a blue car parked outside a diner at night.' };
  const f = fixItem(undefined, fewWords, KW, VIDEO, new Set());
  assert.equal(f.fallback, true);
  assert.match(f.title, /^GTA 6 Endings - A Man in a Black Tank Top/);
  assert.doesNotMatch(f.title, /Put the Law/);
  assert.ok(f.title.length <= TITLE_RULES.max);
  // when the speech says enough, the speech is used — even when the picture says more
  const talk = { start: 10, end: 40, text: 'Once we get this pardon everything changes for us and nobody can touch us again.', visual: 'Two people in a car at night with the headlights on and a long empty road ahead of them.' };
  assert.match(fixItem(undefined, talk, KW, VIDEO, new Set()).title, /^GTA 6 Endings - Once We Get This Pardon Everything Changes/);
});

test('the title is exactly the file name: ? " : . are never left out of the file name alone', () => {
  for (const [raw, want] of [
    ['GTA 6 Endings: Did He Really Do That?', 'GTA 6 Endings - Did He Really Do That'],
    ['GTA 6 Endings: The "True" Ending Revealed', 'GTA 6 Endings - The True Ending Revealed'],
    ['GTA 6 Endings: Jason Says Lucia Wins.', 'GTA 6 Endings - Jason Says Lucia Wins'],
  ]) {
    const f = fixItem({ title: raw }, clip(0), KW, VIDEO, new Set());
    assert.equal(f.title, want, raw);
    assert.equal(f.fileStem, f.title, raw);
    assert.equal(f.fallback, false, raw);
  }
});

test('short speech and no picture → a numbered placeholder, counted on across all clips; hook titles may keep a "?"', async () => {
  const clips = [
    clip(0, { text: 'Hey. Yeah. Okay. Let us go.', visual: null }),
    clip(1, { text: '', visual: null }),
    clip(2, { text: 'Put the law, chase, did. Open it.', visual: null }),
    clip(3), // enough speech for a plain title
  ];
  const logs = [];
  const items = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, llm: async () => { throw new Error('down'); }, log: (m) => logs.push(m) });
  assert.deepEqual(items.map((t) => [t.title, t.untitled, t.fallback]), [
    ['GTA 6 Endings - Moment 1', true, false],
    ['GTA 6 Endings - Moment 2', true, false],
    ['GTA 6 Endings - Moment 3', true, false],
    ['GTA 6 Endings - Clip 3 Jason and Lucia Argue About the Plan', false, true],
  ]);
  assert.ok(items.every((t) => t.fileStem === t.title));
  assert.match(logs.join('\n'), /NOTE: the AI wrote no usable title for 4 of 4 clips: 1 got a title built from the clip's own words — check it; 3 got "Moment n" and need a title of your own\./);
  // hook titles are not file names: ? and : may stay there
  const q = fixItem({ title: 'GTA 6 Endings: Jason Meets His Father', alt_titles: ['GTA 6 Endings: Who Betrays Lucia?', 'GTA 6 Endings: Why Run Now?'] }, clip(0), KW, VIDEO, new Set());
  assert.deepEqual(q.altTitles, ['GTA 6 Endings: Who Betrays Lucia?', 'GTA 6 Endings: Why Run Now?']);
  // the pack says plainly which title was not written by the AI
  assert.match(packText(items[3], clips[3], VIDEO), /NOTE: the AI wrote no usable title for this clip — this is the clip's own words\. Check it before uploading\./);
  assert.doesNotMatch(packText(items[0], clips[0], VIDEO), /NOTE: the AI wrote no usable title/);
});

test('a mostly unusable first answer, then no second answer: the usable titles are kept and the log says exactly that', async () => {
  const clips = Array.from({ length: 4 }, (_, i) => clip(i));
  let calls = 0;
  const logs = [];
  const items = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, llm: async (user) => {
    calls++;
    if (calls === 2) throw new Error('down');
    const numbers = [...user.matchAll(/^(\d+)\. \[/gm)].map((m) => Number(m[1]));
    // first answer: one good title, the rest far too short to say anything
    return JSON.stringify({ clips: numbers.map((n) => ({ title: n === 1 ? 'GTA 6 Endings: Single Parent Promise At The End' : 'GTA 6 Endings: Scene', alt_titles: ['GTA 6 Endings Other Angle'], description: `Scene ${n} shows the characters arguing about the plan.`, tags: ['gta 6'] })) });
  }, log: (m) => logs.push(m) });
  assert.equal(calls, 2);
  assert.equal(items[0].title, 'GTA 6 Endings - Single Parent Promise At The End');
  assert.equal(items[0].fallback, false);
  assert.ok(items.slice(1).every((t) => t.fallback && !t.untitled));
  const text = logs.join('\n');
  assert.match(text, /Most titles for clips 1-4 of 4 broke the rules — asking once more…/);
  assert.match(text, /The title writer did not answer the second time for clips 1-4 of 4 \(down\) — keeping the usable titles from its first answer\./);
  assert.doesNotMatch(text, /using plain titles/);
  assert.match(text, /NOTE: the AI wrote no usable title for 3 of 4 clips: 3 got titles built from the clips' own words — check these\./);
});

test('titles already taken by other clips (`used`) are never given again — compared without case and punctuation', async () => {
  const taken = ['GTA 6 Endings - Scene 2 From The Endings', 'GTA 6 ENDINGS: Scene 5 from the endings'];
  const clips = Array.from({ length: 6 }, (_, i) => clip(i));
  const items = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, used: taken, llm: async (user) => {
    const numbers = [...user.matchAll(/^(\d+)\. \[/gm)].map((m) => Number(m[1]));
    return JSON.stringify({ clips: numbers.map((n) => ({ title: `GTA 6 Endings: Scene ${n} From The Endings` })) });
  } });
  assert.deepEqual(items.map((t) => t.title), [
    'GTA 6 Endings - Scene 1 From The Endings', 'GTA 6 Endings - Scene 2 From The Endings 2', 'GTA 6 Endings - Scene 3 From The Endings',
    'GTA 6 Endings - Scene 4 From The Endings', 'GTA 6 Endings - Scene 5 From The Endings 2', 'GTA 6 Endings - Scene 6 From The Endings',
  ]);
  assert.ok(items.every((t) => t.fileStem === t.title));
});

test('a plain title built from on-screen subtitles carries the words only — never the clip\'s time', () => {
  const sub = { start: 90, end: 122, text: 'Yeah. Drugs work.', visual: null, subtitles: '[01:30] Good, \'cause, you know, being on the run\n[01:32] might involve some running.' };
  const f = fixItem(undefined, sub, KW, VIDEO, new Set());
  assert.equal(f.fallback, true);
  assert.match(f.title, /^GTA 6 Endings - Good, 'cause, You Know, Being on the Run/);
  assert.doesNotMatch(f.title, /\[|\d\d \d\d|\d:/); // no "[01:30]", no "01 30"
  assert.equal(f.fileStem, f.title);
  assert.ok(f.title.length <= TITLE_RULES.max);
});

test('a worse second answer is not used: the better first one is kept, and the log says so', async () => {
  const clips = Array.from({ length: 8 }, (_, i) => clip(i));
  let calls = 0;
  const logs = [];
  const items = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, llm: async (user) => {
    calls++;
    const numbers = [...user.matchAll(/^(\d+)\. \[/gm)].map((m) => Number(m[1]));
    const good = (n) => ({ title: `GTA 6 Endings: Scene ${n} From The Endings`, alt_titles: ['GTA 6 Endings Other Angle'], description: `Scene ${n} shows the characters arguing about the plan.`, tags: ['gta 6'] });
    // first answer: 3 good, 5 too short; second answer: all too short
    return JSON.stringify({ clips: numbers.map((n) => (calls === 1 && n <= 3 ? good(n) : { title: 'GTA 6 Endings: Scene' })) });
  }, log: (m) => logs.push(m) });
  assert.equal(calls, 2);
  assert.deepEqual(items.slice(0, 3).map((t) => t.fallback), [false, false, false]);
  assert.ok(items.slice(3).every((t) => t.fallback));
  assert.match(logs.join('\n'), /The second answer for clips 1-8 of 8 was worse than the first — keeping the first\./);
});

test('titles are written for every clip in order — also when the AI repeats itself or is down', async () => {
  const clips = Array.from({ length: 20 }, (_, i) => clip(i));
  let calls = 0;
  const good = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, llm: async (user) => {
    calls++;
    const numbers = [...user.matchAll(/^(\d+)\. \[/gm)].map((m) => Number(m[1]));
    return JSON.stringify({ clips: numbers.map((n) => ({ title: `GTA 6 Endings: Scene ${n} From The Endings`, alt_titles: ['GTA 6 Endings Other Angle'], description: `Scene ${n} shows the characters arguing about the plan and leaving the city.`, tags: ['gta 6', 'vice city'] })) });
  } });
  assert.equal(calls, 3); // 20 clips in three groups of at most eight
  assert.deepEqual(good.map((t) => t.title), Array.from({ length: 20 }, (_, i) => `GTA 6 Endings - Scene ${i + 1} From The Endings`));
  assert.ok(good.every((t) => t.fileStem === t.title && !t.fallback && !t.untitled));
  assert.match(good[0].hashtags[1], /^#/);

  const same = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, llm: async () => JSON.stringify({ clips: [{ title: 'GTA 6 Endings: Same Title For Everyone' }] }) });
  assert.equal(same.length, 20);
  assert.equal(new Set(same.map((t) => t.title.toLowerCase())).size, 20);
  assert.equal(new Set(same.map((t) => t.fileStem.toLowerCase())).size, 20);
  assert.equal(same[0].title, 'GTA 6 Endings - Same Title For Everyone');
  assert.ok(same.every((t) => t.title.length <= TITLE_RULES.max));

  const down = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, llm: async () => { throw new Error('down'); }, log: () => {} });
  assert.equal(down.length, 20);
  assert.ok(down.every((t) => t.fallback && /^GTA 6 Endings - Clip /.test(t.title) && t.title.length <= TITLE_RULES.max));
  assert.equal(new Set(down.map((t) => t.title.toLowerCase())).size, 20);
});

test('quiet clips without any description get numbered placeholders, never identical names', async () => {
  const clips = Array.from({ length: 4 }, (_, i) => clip(i, { text: '', visual: null }));
  const items = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, llm: async () => { throw new Error('down'); }, log: () => {} });
  assert.deepEqual(items.map((t) => t.title), ['GTA 6 Endings - Moment 1', 'GTA 6 Endings - Moment 2', 'GTA 6 Endings - Moment 3', 'GTA 6 Endings - Moment 4']);
  assert.ok(items.every((t) => t.untitled));
});

test('a video without any main keyword still gets clean titles (nothing meaningless is forced in)', async () => {
  const clips = Array.from({ length: 10 }, (_, i) => clip(i));
  const none = { main: '', focus: ['vice city'] };
  const items = await writeTitles({ videoTitle: '2026-11-19 20-00-00', keywords: none, clips, llm: async () => { throw new Error('down'); }, log: () => {} });
  assert.equal(items.length, 10);
  assert.ok(items.every((t) => !/^Video |^2026| - /.test(t.title) && t.title.length <= TITLE_RULES.max));
  assert.equal(new Set(items.map((t) => t.title.toLowerCase())).size, 10);
  const f = fixItem({ title: 'Jason And Lucia Plan The Escape' }, clip(0), none, 'v', new Set());
  assert.equal(f.title, 'Jason And Lucia Plan The Escape');
  assert.deepEqual(f.hashtags, ['#ViceCity']);
  assert.ok(f.tags.length >= 1 && !f.tags.includes(''));
});

test('the text pack has everything asked for, and the CSV quotes cells the standard way', () => {
  const item = { title: 'GTA 6 Endings - Jason And Lucia Plan The Escape', altTitles: ['GTA 6 Endings The Escape Plan', 'GTA 6 Endings Leaving Vice City'], description: 'They decide to leave.', tags: ['gta 6 endings', 'vice city'], hashtags: ['#GTA6Endings'] };
  const text = packText(item, { ...clip(0), visual: 'Two people in a car at night.', reason: 'Strong dialogue' }, VIDEO);
  for (const part of [item.title, '1. GTA 6 Endings The Escape Plan', '2. GTA 6 Endings Leaving Vice City', 'DESCRIPTION', 'They decide to leave.', 'gta 6 endings, vice city', '#GTA6Endings', 'Time in the source video: 57:00 - 58:00', `Source video: ${VIDEO}`, 'Two people in a car at night.', 'Why the AI picked this moment: Strong dialogue', 'What is said: "Clip 0: Jason and Lucia argue']) {
    assert.ok(text.includes(part), `pack is missing: ${part}`);
  }
  assert.doesNotMatch(text, /NO AUTOMATIC TITLE/);
  assert.match(packText(item, { start: 10, end: 40 }, 'v'), /no clear speech/);
  const csv = packCsv([{ file: 'a.mp4', title: 'He Said "Hi, there"', altTitles: ['x', 'y'], description: 'd,e', tags: ['t1', 't2'], hashtags: ['#h'], start: 61, end: 122, videoTitle: 'v' }]);
  assert.match(csv, /^"file","title","alt titles"/);
  assert.ok(csv.includes('"He Said ""Hi, there"""'));
  assert.ok(csv.includes('"x | y"'));
  assert.ok(csv.includes('"01:01","02:02"'));
  assert.equal(ALT_TITLES, 4);
});
