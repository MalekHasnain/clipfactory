import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TITLE_RULES, TAGS_MAX_CHARS, PLAIN_MIN_WORDS, cleanTitle, clipTitleTo, titleCase, restoreKeywords, keywordTitle, ensureKeyword, titleContent,
  shapeTitle, fallbackTitle, bestSentence, untitledTitle, fileStem, uniqueTitle, isUsed, cleanTags, hashtagsFor,
} from '../lib/titles.mjs';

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

test('capital letters: title style, with the keywords spelled their own way', () => {
  assert.equal(titleCase('jason and lucia plan the escape'), 'Jason and Lucia Plan the Escape');
  assert.equal(keywordTitle('GTA 6 endings'), 'GTA 6 Endings');
  assert.equal(keywordTitle('break a bad habit'), 'Break a Bad Habit');
  assert.equal(restoreKeywords(titleCase('the gta 6 endings list'), { main: 'GTA 6', focus: ['GTA 6 endings'] }), 'The GTA 6 Endings List');
  assert.equal(restoreKeywords(titleCase('the tiktok gta vi trend'), { main: 'GTA VI', focus: ['Gta 6 TikTok trend'] }), 'The TikTok GTA VI Trend');
});

test('hook titles get the keyword put in front only when it is missing', () => {
  assert.equal(ensureKeyword('Jason Escapes The Cops', 'GTA 6'), 'GTA 6 Jason Escapes The Cops');
  assert.equal(ensureKeyword('Every Ending Ranked In GTA 6', 'GTA 6'), 'Every Ending Ranked In GTA 6');
  assert.equal(ensureKeyword('Jason Escapes', 'gta 6 endings'), 'GTA 6 Endings Jason Escapes');
  assert.equal(ensureKeyword('Jason Escapes', ''), 'Jason Escapes');
  assert.equal(ensureKeyword('He Said It Again', 'AI'), 'AI He Said It Again'); // "again" does not contain the keyword "AI"
  assert.equal(ensureKeyword('The AI Speaks', 'AI'), 'The AI Speaks');
});

test('every clip title has the shape "<keyword> - <what happens>"', () => {
  const main = 'GTA 6 endings';
  assert.equal(shapeTitle('GTA 6 Endings: Single Parent Promise', main), 'GTA 6 Endings - Single Parent Promise'); // colon → dash
  assert.equal(shapeTitle('GTA 6 Endings True Couple Pardon Scene', main), 'GTA 6 Endings - True Couple Pardon Scene');
  assert.equal(shapeTitle('GTA 6 endings: lowercase keyword', main), 'GTA 6 Endings - lowercase keyword'); // keyword written plainly → title capital letters
  assert.equal(shapeTitle('Every Ending Ranked In GTA 6', 'GTA 6'), 'GTA 6 - Every Ending Ranked'); // keyword at the back → in front
  assert.equal(shapeTitle('Jason And Lucia Plan The Escape', 'GTA 6'), 'GTA 6 - Jason And Lucia Plan The Escape'); // keyword missing → in front
  assert.equal(shapeTitle('GTA 6', 'GTA 6'), 'GTA 6');
  assert.equal(shapeTitle('', 'GTA 6'), 'GTA 6');
  assert.equal(shapeTitle('Every Ending Ranked In GTA 6', ''), 'Every Ending Ranked In GTA 6'); // no main keyword: left alone
  const long = shapeTitle('GTA 6 ' + Array.from({ length: 14 }, (_, i) => `word${i}`).join(' '), 'GTA 6');
  assert.ok(long.length <= TITLE_RULES.max && long.startsWith('GTA 6 - ') && !/ -$/.test(long));
});

test('what a title says about the clip (the part after the keyword)', () => {
  assert.equal(titleContent('GTA 6 Endings: Single Parent Promise', 'GTA 6 endings'), 'Single Parent Promise');
  assert.equal(titleContent('GTA 6 Endings - True Couple Pardon Scene', 'GTA 6 endings'), 'True Couple Pardon Scene');
  assert.equal(titleContent('GTA 6 Endings', 'GTA 6 endings'), '');
  assert.equal(titleContent('Every Ending Ranked In GTA 6', 'GTA 6'), 'Every Ending Ranked In GTA 6');
});

test('the sentence that says the most is chosen among several texts', () => {
  assert.equal(bestSentence(['Short one. This sentence clearly says a lot more than the other one here.']), 'This sentence clearly says a lot more than the other one here.');
  assert.equal(bestSentence(['Put the Law, Chase, Did.', 'A man aims a pistol at a blue car parked outside a diner at night.']), 'A man aims a pistol at a blue car parked outside a diner at night.');
  assert.equal(bestSentence(['just two words', 'ok']), 'just two words'); // the only piece with three or more words
  assert.equal(bestSentence(['ok', 'fine']), 'ok fine'); // nothing with three or more words: all the words there are
  assert.equal(bestSentence([null, '']), '');
});

test('a plain title is built from the clip text, in the same shape; too few words → nothing', () => {
  const t = fallbackTitle('I am proud of us Lou. We went through hell and back, and here we are on the other side together now.', { main: 'GTA 6' });
  assert.match(t, /^GTA 6 - /);
  assert.ok(t.length <= TITLE_RULES.max);
  assert.doesNotMatch(t, / (and|or|the|a|an|in|on|at|to|of|for)$/i); // never a hanging small word at the end
  assert.equal(fallbackTitle('', { main: 'GTA 6' }), '');
  // too few words say nothing about a clip
  assert.equal(fallbackTitle('Hey. Yeah. Okay. Let us go.', { main: 'GTA 6' }), '');
  assert.equal(fallbackTitle('Put the Law, Chase, Did. Open the door.', { main: 'GTA 6' }), '');
  // the longest start that fits, without the hanging word the sentence itself ended with
  assert.equal(fallbackTitle('A car speeds down the dusty road past the old corn sign at', { main: 'GTA 6' }), 'GTA 6 - A Car Speeds Down the Dusty Road Past the Old Corn');
  assert.equal(PLAIN_MIN_WORDS, 6);
});

test('a clip with no speech and no picture gets an honest numbered placeholder', () => {
  assert.equal(untitledTitle('GTA 6', 3), 'GTA 6 - Moment 3');
  assert.equal(untitledTitle('gta 6 endings', 1), 'GTA 6 Endings - Moment 1');
  assert.equal(untitledTitle('', 3), 'Clip 3');
});

test('file names: the title itself, only swapping what file names cannot contain', () => {
  const t = shapeTitle('GTA 6 Endings: Father Draws Them Off', 'GTA 6 endings');
  assert.equal(fileStem(t), t); // title and file name are the same text
  assert.equal(fileStem('GTA 6: All 15 Endings? "True Ending"'), 'GTA 6 All 15 Endings True Ending');
  assert.equal(fileStem('a/b\\c:d*e?f"g<h>i|j'), 'a b c d e f g h i j');
  assert.equal(fileStem(' clip.. '), 'clip');
  assert.equal(fileStem('???'), 'clip');
  assert.equal(fileStem('.hidden'), 'hidden');
  assert.equal(fileStem('con'), '_con');
  assert.equal(fileStem('🎬'.repeat(100)), 'clip');
  assert.ok(fileStem(Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ')).length <= TITLE_RULES.stemMax);
  assert.equal(fileStem('GTA 6 Über Escaped Endings'), 'GTA 6 Über Escaped Endings');
});

test('the same title twice gets a number — and never gets longer than the limit', () => {
  const seen = new Set();
  assert.deepEqual(['A', 'a', 'A'].map((t) => uniqueTitle(t, seen)), ['A', 'a 2', 'A 3']);
  assert.equal(isUsed('A', new Set(['a'])), true);
  const full = ('GTA 6 - ' + Array.from({ length: 9 }, (_, i) => `word${i}`).join(' ')).slice(0, 60); // exactly 60 characters
  assert.equal(full.length, TITLE_RULES.max);
  const set = new Set();
  assert.equal(uniqueTitle(full, set), full);
  const again = uniqueTitle(full, set);
  assert.ok(again.length <= TITLE_RULES.max && again.endsWith(' 2') && full.startsWith(again.slice(0, 20)));
});

test('tags: lower-case, no doubles, under the tags-box limit', () => {
  assert.deepEqual(cleanTags(['GTA 6', 'gta 6', '#Vice City', '', 'x'.repeat(600)]), ['gta 6', 'vice city']);
  const many = cleanTags(Array.from({ length: 60 }, (_, i) => `gta 6 clip number ${i} from vice city`));
  assert.ok(many.join(', ').length <= TAGS_MAX_CHARS);
  assert.ok(many.length >= 10 && many.length <= 25);
  assert.deepEqual(cleanTags('gta 6, vice city , gta 6'), ['gta 6', 'vice city']);
});

test('hashtags: no spaces inside, capital first letters, acronyms kept, at most three', () => {
  assert.deepEqual(hashtagsFor({ main: 'GTA 6 endings', focus: ['gta 6 all endings', 'true ending'] }), ['#GTA6Endings', '#GTA6AllEndings', '#TrueEnding']);
  assert.deepEqual(hashtagsFor({ main: 'GTA 6', focus: ['GTA 6', 'GTA 6'] }), ['#GTA6']);
  assert.deepEqual(hashtagsFor({ main: 'Résumé été', focus: [] }), ['#ResumeEte']);
  assert.deepEqual(hashtagsFor({ main: '', focus: [] }), []);
});
