import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanTitle, clipTitleTo, ensureKeyword, titleCase, restoreKeywords, fallbackTitle, fileStem, uniqueValue, cleanTags,
  hashtagsFor, packText, packCsv, fallbackKeywords, extractKeywords, fixItem, writeTitles, TITLE_RULES, TAGS_MAX_CHARS,
} from '../lib/titles.mjs';

const KW = { main: 'GTA 6', focus: ['GTA 6 endings', 'Vice City', 'true ending'] };
const VIDEO = 'GTA 6 - ALL 15 ENDINGS (True, Good, Bad) | Grand Theft Auto VI 100%';
const clip = (n, extra = {}) => ({ start: 3420 + n * 70, end: 3480 + n * 70, text: `Clip ${n}: Jason and Lucia argue about the plan and decide to leave Vice City tonight.`, ...extra });

test('titles are cleaned: hashtags, emoji, stray quotes and spacing', () => {
  assert.equal(cleanTitle('#GTA6  GTA 6: Jason Escapes 🚗 !'), 'GTA 6: Jason Escapes!');
  assert.equal(cleanTitle('"GTA 6 Ending"'), 'GTA 6 Ending');
  assert.equal(cleanTitle('Line one\nline two'), 'Line one line two');
});

test('titles are never longer than the limit and are cut at a word', () => {
  const long = 'GTA 6 Jason And Lucia Plan Their Big Escape From Vice City While The Cops Are Chasing Them Tonight';
  const cut = clipTitleTo(long);
  assert.ok(cut.length <= TITLE_RULES.max);
  assert.ok(long.startsWith(cut));
  assert.doesNotMatch(cut, / $/);
  assert.equal(clipTitleTo('Short title'), 'Short title');
});

test('every title carries the main keyword', () => {
  assert.equal(ensureKeyword('Jason Escapes The Cops', 'GTA 6'), 'GTA 6 Jason Escapes The Cops');
  assert.equal(ensureKeyword('GTA 6 Jason Escapes', 'gta 6'), 'GTA 6 Jason Escapes');
  const forced = ensureKeyword('x'.repeat(59), 'GTA 6');
  assert.match(forced, /^GTA 6 /);
  assert.ok(forced.length <= TITLE_RULES.max);
});

test('plain titles keep the spelling of the video keywords and normal capital letters', () => {
  assert.equal(restoreKeywords(titleCase('the gta 6 endings list'), KW), 'The GTA 6 Endings List');
  assert.equal(titleCase('jason and lucia plan the escape'), 'Jason and Lucia Plan the Escape');
  assert.equal(restoreKeywords(titleCase('the tiktok gta vi trend'), { main: 'GTA VI', focus: ['Gta 6 TikTok trend'] }), 'The TikTok GTA VI Trend');
});

test('a plain title is built from the clip text when the AI gives nothing', () => {
  const t = fallbackTitle('I am proud of us Lou. We went through hell and back, and here we are on the other side together now.', KW);
  assert.match(t, /^GTA 6 /);
  assert.ok(t.length <= TITLE_RULES.max);
  assert.equal(fallbackTitle('', KW), 'GTA 6');
});

test('file names: only characters that are not allowed are swapped', () => {
  assert.equal(fileStem('GTA 6: All 15 Endings? "True Ending"'), 'GTA 6 All 15 Endings True Ending');
  assert.equal(fileStem('a/b\\c:d*e?f"g<h>i|j'), 'a b c d e f g h i j');
  assert.equal(fileStem(' clip.. '), 'clip');
  assert.equal(fileStem('???'), 'clip');
  assert.equal(fileStem('.hidden'), 'hidden');
  assert.equal(fileStem('con'), '_con');
  assert.equal(fileStem('GTA 6 Über Escaped Endings'), 'GTA 6 Über Escaped Endings');
  const long = fileStem(Array.from({ length: 40 }, (_, i) => `word${i}`).join(' '));
  assert.ok(long.length <= TITLE_RULES.stemMax);
  assert.equal(fileStem('🎬'.repeat(100)), 'clip'); // emoji are not allowed in file names here: a safe name is used
});

test('the same title twice gets a number; different casing counts as the same', () => {
  const seen = new Set();
  assert.deepEqual(['A', 'a', 'A'].map((t) => uniqueValue(t, seen)), ['A', 'a 2', 'A 3']);
});

test('tags: lower-case, no doubles, under the tags-box limit', () => {
  assert.deepEqual(cleanTags(['GTA 6', 'gta 6', '#Vice City', '', 'x'.repeat(600)]), ['gta 6', 'vice city']);
  const many = cleanTags(Array.from({ length: 60 }, (_, i) => `gta 6 clip number ${i} from vice city`));
  assert.ok(many.join(', ').length <= TAGS_MAX_CHARS);
  assert.ok(many.length >= 10 && many.length <= 25);
  assert.deepEqual(cleanTags('gta 6, vice city , gta 6'), ['gta 6', 'vice city']);
});

test('hashtags have no spaces inside and there are at most three', () => {
  assert.deepEqual(hashtagsFor(KW), ['#GTA6', '#GTA6Endings', '#ViceCity']);
  assert.deepEqual(hashtagsFor({ main: 'GTA 6', focus: ['GTA 6', 'GTA 6'] }), ['#GTA6']);
  assert.deepEqual(hashtagsFor({ main: 'Résumé été', focus: [] }), ['#ResumeEte']);
  assert.deepEqual(hashtagsFor({ main: '', focus: [] }), []);
});

test('the text pack for one clip has everything asked for', () => {
  const item = { title: 'GTA 6 Jason And Lucia Plan The Escape', altTitles: ['GTA 6 The Escape Plan', 'GTA 6 Leaving Vice City'], description: 'They decide to leave.', tags: ['gta 6', 'gta 6 endings'], hashtags: ['#GTA6'] };
  const text = packText(item, { ...clip(0), visual: 'Two people in a car at night.', reason: 'Strong dialogue' }, VIDEO);
  for (const part of ['GTA 6 Jason And Lucia Plan The Escape', '1. GTA 6 The Escape Plan', '2. GTA 6 Leaving Vice City', 'DESCRIPTION', 'They decide to leave.', 'gta 6, gta 6 endings', '#GTA6', 'Time in the source video: 57:00 - 58:00', `Source video: ${VIDEO}`, 'Two people in a car at night.', 'Why the AI picked this moment: Strong dialogue', 'What is said: "Clip 0: Jason and Lucia argue']) {
    assert.ok(text.includes(part), `pack is missing: ${part}`);
  }
  assert.match(packText(item, { start: 10, end: 40 }, 'v'), /no clear speech/);
});

test('the CSV quotes cells the standard way', () => {
  const csv = packCsv([{ file: 'a.mp4', title: 'He Said "Hi"', altTitles: ['x', 'y'], description: 'd,e', tags: ['t1', 't2'], hashtags: ['#h'], start: 61, end: 122, videoTitle: 'v' }]);
  assert.match(csv, /^"file","title","alt titles"/);
  assert.ok(csv.includes('"He Said ""Hi"""'));
  assert.ok(csv.includes('"x | y"'));
  assert.ok(csv.includes('"01:01","02:02"'));
});

test('main keyword fallback comes from the start of the video title', () => {
  assert.deepEqual(fallbackKeywords(VIDEO), { main: 'GTA 6', focus: [] });
  assert.equal(fallbackKeywords('GTA 6: every ending').main, 'GTA 6');
  assert.equal(fallbackKeywords('How to make the perfect cup of chai at home').main, 'How to make');
  assert.deepEqual(fallbackKeywords(''), { main: '', focus: [] });
  // a recording whose name is only a date and time has no keyword in its name
  assert.deepEqual(fallbackKeywords('2026-11-19 20-00-00'), { main: '', focus: [] });
  assert.deepEqual(fallbackKeywords('rec 11 19 2026 8pm'), { main: '', focus: [] });
});

test('a video without any main keyword still gets clean titles (nothing meaningless is forced in)', async () => {
  const clips = Array.from({ length: 10 }, (_, i) => clip(i));
  const none = { main: '', focus: ['vice city'] };
  const items = await writeTitles({ videoTitle: '2026-11-19 20-00-00', keywords: none, clips, llm: async () => { throw new Error('down'); }, log: () => {} });
  assert.equal(items.length, 10);
  assert.ok(items.every((t) => !/^Video |^2026/.test(t.title) && t.title.length <= TITLE_RULES.max && t.altTitles.every((a) => !/^Video /.test(a))));
  assert.equal(new Set(items.map((t) => t.title.toLowerCase())).size, 10);
  const f = fixItem({ title: 'Jason And Lucia Plan The Escape' }, clip(0), none, 'v', new Set());
  assert.equal(f.title, 'Jason And Lucia Plan The Escape');
  assert.deepEqual(f.hashtags, ['#ViceCity']);
  assert.ok(f.tags.length >= 1 && !f.tags.includes(''));
});

test('keyword extraction takes the AI answer, spells the main keyword like the video title, keeps keywords calm, and falls back when unusable', async () => {
  const good = await extractKeywords({ videoTitle: 'GTA 6 - ALL ENDINGS AND THE TRUE ENDING | Grand Theft Auto VI', llm: async () => JSON.stringify({ main: '"gta 6"', focus: ['ALL ENDINGS', 'all endings', 'GTA 6 All Endings', 'Grand Theft Auto VI', 'the true ending', 'TikTok trend', 'a', 7] }) });
  assert.deepEqual(good, { main: 'GTA 6', focus: ['all endings', 'GTA 6 all endings', 'grand theft auto vi', 'the true ending', 'TikTok trend'] });
  const shouty = await extractKeywords({ videoTitle: 'GTA 6 ENDINGS - EVERY ENDING EXPLAINED', llm: async () => JSON.stringify({ main: 'gta 6 endings', focus: ['every ending'] }) });
  assert.deepEqual(shouty, { main: 'GTA 6 endings', focus: ['every ending'] });
  const bad = await extractKeywords({ videoTitle: VIDEO, llm: async () => JSON.stringify({ main: '', focus: 'x' }) });
  assert.deepEqual(bad, { main: 'GTA 6', focus: [] });
  const broken = await extractKeywords({ videoTitle: VIDEO, llm: async () => { throw new Error('down'); }, log: () => {} });
  assert.equal(broken.main, 'GTA 6');
  assert.deepEqual(fallbackKeywords('GTA 6 ENDINGS - every ending'), { main: 'GTA 6 endings', focus: [] });
});

test('one AI answer is checked against every title rule', () => {
  const seen = new Set();
  const f = fixItem({
    title: 'Jason And Lucia Plan Their Big Escape From Vice City While The Cops Chase Them Down Tonight #GTA6',
    alt_titles: ['GTA 6 Leaving Vice City Tonight', 'gta 6 leaving vice city tonight', 'short', 'Cops Chase The Couple'],
    description: 'ab', tags: ['GTA 6 Endings', '#true ending'],
  }, clip(0), KW, VIDEO, seen);
  assert.ok(f.title.length <= TITLE_RULES.max);
  assert.match(f.title, /^GTA 6 /);
  assert.equal(f.fallback, false);
  assert.deepEqual(f.altTitles, ['GTA 6 Leaving Vice City Tonight', 'GTA 6 Cops Chase The Couple']); // doubles dropped, too-short dropped, keyword added
  assert.match(f.description, /^Clip from "GTA 6 - ALL 15 ENDINGS \(True, Good, Bad\).* at 57:00-58:00\./);
  assert.deepEqual(f.tags.slice(0, 2), ['gta 6 endings', 'true ending']);
  assert.ok(f.tags.includes('gta 6'));
  assert.equal(f.fileStem, f.title);

  const none = fixItem(undefined, clip(1), KW, VIDEO, seen);
  assert.equal(none.fallback, true);
  assert.match(none.title, /^GTA 6 Clip 1/);
  assert.notEqual(none.title, f.title);
});

test('titles are written for every clip in order — also when the AI repeats itself or is down', async () => {
  const clips = Array.from({ length: 20 }, (_, i) => clip(i));
  let calls = 0;
  const good = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, llm: async (user) => {
    calls++;
    const numbers = [...user.matchAll(/^(\d+)\. \[/gm)].map((m) => Number(m[1]));
    return JSON.stringify({ clips: numbers.map((n) => ({ title: `GTA 6 Scene ${n} From The Endings`, alt_titles: [`GTA 6 Scene ${n} Other Angle`], description: `Scene ${n} shows the characters arguing about the plan and leaving the city.`, tags: ['gta 6', 'vice city'] })) });
  } });
  assert.equal(calls, 3); // 20 clips in three groups of at most eight
  assert.deepEqual(good.map((t) => t.title), Array.from({ length: 20 }, (_, i) => `GTA 6 Scene ${i + 1} From The Endings`));
  assert.ok(good.every((t) => t.altTitles.length === 1 && t.tags.includes('gta 6') && !t.fallback));

  const same = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, llm: async () => JSON.stringify({ clips: [{ title: 'GTA 6 Same Title For Everyone' }] }) });
  assert.equal(same.length, 20);
  assert.equal(new Set(same.map((t) => t.title.toLowerCase())).size, 20);
  assert.equal(new Set(same.map((t) => t.fileStem.toLowerCase())).size, 20);
  assert.equal(same[0].title, 'GTA 6 Same Title For Everyone');

  const down = await writeTitles({ videoTitle: VIDEO, keywords: KW, clips, llm: async () => { throw new Error('down'); }, log: () => {} });
  assert.equal(down.length, 20);
  assert.ok(down.every((t) => t.fallback && /^GTA 6 /.test(t.title) && t.title.length <= TITLE_RULES.max));
  assert.equal(new Set(down.map((t) => t.title.toLowerCase())).size, 20);
});
