import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fallbackKeywords, extractKeywords } from '../lib/keywords.mjs';
import { calm, isShouted } from '../lib/titles.mjs';

const VIDEO = 'GTA 6 - ALL 15 ENDINGS (True, Good, Bad, Psycho, Couple, Single) | Grand Theft Auto VI 100%';

test('shouted words in a video title are calmed down; acronyms and brands keep their capitals', () => {
  assert.equal(calm('GTA 6 - ALL 15 ENDINGS'), 'GTA 6 - all 15 endings');
  assert.equal(calm('FIFA 23 ASMR Gameplay'), 'FIFA 23 ASMR Gameplay');
  assert.equal(calm('TIKTOK XBOX ONE'), 'TIKTOK XBOX one');
  assert.equal(calm('Every Ending Explained'), 'Every Ending Explained');
  assert.equal(calm('GTA 6 GAMEPLAY'), 'GTA 6 gameplay'); // one shouted word on its own is still shouting
});

test('capitals in a normal title are there on purpose: POV, VI, BMW and "NPCs" are not broken', () => {
  assert.equal(calm('GTA 6 POV Gameplay'), 'GTA 6 POV Gameplay');
  assert.equal(calm('BMW M5 Review'), 'BMW M5 Review');
  assert.equal(calm('GTA VI'), 'GTA VI');
  assert.equal(calm('GTA IV Mods'), 'GTA IV Mods');
  assert.equal(calm('GTA 6 Trolling NPCs'), 'GTA 6 Trolling NPCs');
  assert.equal(calm('GTA 6 NPCs TROLLING'), 'GTA 6 NPCs trolling'); // the shouted word is calmed, the plural acronym stays
  assert.equal(calm("IT'S OVER"), "it's over");
  assert.equal(isShouted('GTA 6 - ALL 15 ENDINGS'), true);
  assert.equal(isShouted('GTA 6 POV Gameplay'), false);
});

test('main keyword fallback comes from the start of the video title', () => {
  assert.deepEqual(fallbackKeywords(VIDEO), { main: 'GTA 6', focus: [] });
  assert.equal(fallbackKeywords('GTA 6: every ending').main, 'GTA 6');
  assert.equal(fallbackKeywords('How to make the perfect cup of chai at home').main, 'How to make');
  assert.deepEqual(fallbackKeywords(''), { main: '', focus: [] });
  // a recording whose name is only a date and time has no keyword in its name
  assert.deepEqual(fallbackKeywords('2026-11-19 20-00-00'), { main: '', focus: [] });
  assert.deepEqual(fallbackKeywords('rec 11 19 2026 8pm'), { main: '', focus: [] });
  assert.deepEqual(fallbackKeywords('OBS recording final'), { main: '', focus: [] });
});

test('keyword extraction takes the AI answer, spells the main keyword like the video title, keeps keywords calm', async () => {
  const good = await extractKeywords({ videoTitle: 'GTA 6 - ALL ENDINGS AND THE TRUE ENDING | Grand Theft Auto VI', llm: async () => JSON.stringify({ main: '"gta 6"', focus: ['ALL ENDINGS', 'all endings', 'GTA 6 All Endings', 'Grand Theft Auto VI', 'the true ending', 'TikTok trend', 'a', 7] }) });
  assert.deepEqual(good, { main: 'GTA 6', focus: ['all endings', 'GTA 6 all endings', 'grand theft auto VI', 'the true ending', 'TikTok trend'] });
  const shouty = await extractKeywords({ videoTitle: 'GTA 6 ENDINGS - EVERY ENDING EXPLAINED', llm: async () => JSON.stringify({ main: 'gta 6 endings', focus: ['every ending'] }) });
  assert.deepEqual(shouty, { main: 'GTA 6 endings', focus: ['every ending'] });
  const brand = await extractKeywords({ videoTitle: 'FIFA 23 ASMR', llm: async () => JSON.stringify({ main: 'fifa 23', focus: ['asmr'] }) });
  assert.deepEqual(brand, { main: 'FIFA 23', focus: ['ASMR'] });
});

test('acronyms the AI writes in capitals are not broken ("GTA VI", "POV", "NPCs"); a shouted keyword is calmed', async () => {
  const r = await extractKeywords({ videoTitle: 'GTA 6 - Secret Dating Mission! (Jason & Lucia)', llm: async () => JSON.stringify({ main: 'GTA 6', focus: ['GTA VI gameplay', 'POV drive', 'NPC Reactions on Vice Beach', 'NPCs trolling', 'ALL ENDINGS', 'gta vi mods'] }) });
  assert.deepEqual(r.focus, ['GTA VI gameplay', 'POV drive', 'NPC reactions on vice beach', 'NPCs trolling', 'all endings', 'GTA VI mods']);
  // the main keyword too: spelled like the title, Roman numerals kept
  const vi = await extractKeywords({ videoTitle: 'GTA VI - Official Gameplay', llm: async () => JSON.stringify({ main: 'gta vi', focus: [] }) });
  assert.equal(vi.main, 'GTA VI');
  const small = await extractKeywords({ videoTitle: 'gta 6 endings', llm: async () => JSON.stringify({ main: 'GTA 6 ENDINGS', focus: [] }) });
  assert.equal(small.main, 'gta 6 endings'); // the title is not shouted, so the keyword follows the title
});

test('keyword extraction falls back when the AI is unusable, and shows the transcript when the title is only a file name', async () => {
  const bad = await extractKeywords({ videoTitle: VIDEO, llm: async () => JSON.stringify({ main: '', focus: 'x' }) });
  assert.deepEqual(bad, { main: 'GTA 6', focus: [] });
  const broken = await extractKeywords({ videoTitle: VIDEO, llm: async () => { throw new Error('down'); }, log: () => {} });
  assert.equal(broken.main, 'GTA 6');
  let asked = '';
  const fromContext = await extractKeywords({ videoTitle: '2026-11-19 20-00-00', context: 'Welcome back to Vice City, today we unlock every ending.', llm: async (user) => { asked = user; return JSON.stringify({ main: 'vice city', focus: ['every ending'] }); } });
  assert.deepEqual(fromContext, { main: 'vice city', focus: ['every ending'] });
  assert.match(asked, /START OF WHAT IS SAID IN THE VIDEO: "Welcome back to Vice City/);
  assert.match(asked, /may be only a file name/);
});
