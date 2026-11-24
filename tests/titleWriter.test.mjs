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
