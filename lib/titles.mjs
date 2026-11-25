// Title rules — pure functions, covered by automatic tests. No network, no files.
// From the research of 2026-11-25: a YouTube title may be 100 characters, but phones cut
// Shorts titles at about 40 — so the keyword goes first and titles stay at 20–60 characters.
// Every title has the same shape: "<main keyword> - <what happens>", so the title is exactly
// the same text as the video file's name.

export const TITLE_RULES = { min: 20, idealMin: 30, max: 60, hardMax: 100, stemMax: 90 };
export const TAGS_MAX_CHARS = 480; // YouTube's tags box holds about 500 characters in total
export const ALT_TITLES = 4; // hook titles kept per clip
export const ALT_ASKED = 5; // hook titles asked from the AI (a few usually break a rule)
export const BATCH = 8; // clips per AI call when writing titles

export const tidy = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const SMALL = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'nor', 'for', 'so', 'yet', 'in', 'on', 'at', 'to', 'of', 'by', 'with', 'vs', 'as', 'is', 'it']);
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Titles are compared without case or punctuation ("GTA 6: Scene" and "gta 6 - scene" are the same title).
export const titleKey = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// Does the text start with the keyword (as whole words), followed by a space, a separator such
// as ":" or " - ", or the end?
const sameHead = (text, keyword) => new RegExp(`^${escapeRe(keyword.trim())}(?:$|[\\s:|\\-–—])`, 'i').test(text.trim());

// Words that are normally written in capitals (acronyms, brands, Roman numerals such as VI).
// In a title written in capitals ("FIFA 23 ASMR CHALLENGE", "ALL 15 ENDINGS") these keep their
// capitals; its other capitalised words are ordinary words that were shouted and are calmed down.
const ACRONYMS = new Set([
  'FIFA', 'UEFA', 'FIBA', 'NASCAR', 'ASMR', 'NASA', 'CERN', 'NOAA', 'USDA', 'FEMA', 'OSHA', 'FDIC', 'USPS', 'FEDEX', 'EBAY', 'TIKTOK', 'XBOX',
  'SEGA', 'NVIDIA', 'ASUS', 'IKEA', 'LEGO', 'LGBTQ', 'PTSD', 'ADHD', 'SWAT', 'ASAP', 'TLDR', 'NSFW', 'YOLO', 'FOMO', 'FWIW', 'LMAO', 'SAAS',
  'HTML', 'HTTP', 'HTTPS', 'SMTP', 'JSON', 'YAML', 'WIFI', 'OLED', 'QLED', 'AMOLED', 'CUDA', 'DLSS', 'MMORPG', 'MOBA', 'JRPG', 'IMSA', 'BTCC', 'TLOU',
]);
const ACRONYMS3 = new Set([
  'GTA', 'NBA', 'NFL', 'NHL', 'MLB', 'MLS', 'UFC', 'CNN', 'BBC', 'FBI', 'CIA', 'NSA', 'DEA', 'HBO', 'WWE', 'NXT', 'AEW', 'MMA', 'FIA', 'WEC', 'DTM',
  'USB', 'GPU', 'CPU', 'SSD', 'HDD', 'RAM', 'HDR', 'QHD', 'UHD', 'FPS', 'RPG', 'RTS', 'MMO', 'DLC', 'NPC', 'HUD', 'UFO', 'VAT', 'IRS', 'CEO', 'CFO',
  'USA', 'UAE', 'DIY', 'FAQ', 'PDF', 'CSV', 'XML', 'CSS', 'SQL', 'API', 'SDK', 'VPN', 'DNS', 'SSH', 'FTP', 'NAS', 'AWS', 'GMB', 'RDR', 'DMC', 'GOW',
  'COD', 'LOL', 'SSB', 'DBZ', 'MHA', 'FOV', 'ELM', 'KBM', 'OGS', 'TDK', 'DMV', 'ATM', 'GDP', 'CPI', 'IPO', 'ETF', 'ROI', 'KPI', 'SEO', 'PPC', 'CRM',
  'ERP', 'EMS', 'MRI', 'CTO', 'LIV', 'MTG', 'DND', 'TCG', 'CCG', 'PVP', 'PVE', 'DPS', 'AOC', 'FOMC', 'IMF', 'WTO', 'OPEC',
  // often seen in gaming and YouTube titles; II, IV, VI, IX … are Roman numerals ("GTA VI", "GTA IV")
  'POV', 'BMW', 'KSI', 'RTX', 'GTX', 'IRL', 'OMG', 'WTF', 'FTW', 'TBH', 'NGL', 'IDK', 'AFK', 'LFG', 'AAA', 'FHD', 'NFT', 'SUV',
  'ATV', 'MVP', 'SMG', 'LMG', 'FFA', 'CTF', 'TDM', 'FPP', 'TPP', 'ESL', 'APD', 'SAS', 'SRT', 'AMG', 'III', 'VII', 'XII', 'XIV', 'XVI', 'XXI',
]);
const ACRONYMS2 = new Set([
  'UK', 'US', 'PC', 'AI', 'TV', 'PS', 'XP', 'HP', 'MP', 'VR', 'AR', 'HD', 'SD', 'DJ', 'MC', 'DC', 'BC', 'AD', 'OK', 'UN', 'EU', 'IO', 'OS', 'MS', 'EA', 'GT', 'SF', 'LA', 'NY', 'IP', 'ID', 'DB', 'UI', 'UX', 'QA', 'QC', 'HR', 'PR', 'AP', 'CD', 'BT',
  'II', 'IV', 'VI', 'IX', 'PD', 'RP', 'KD', 'IG', 'OP', 'GG', 'DM', 'SS', 'VC', 'SA', 'OG',
]);
export const isAcronym = (word) => /^[A-Z0-9]{2,}$/.test(word) && (ACRONYMS.has(word) || ACRONYMS3.has(word) || ACRONYMS2.has(word));
// A real word has two letters or more in a row ("GTA", "NPCs", "Gameplay" — not "a", "-" or "6").
// A word with a digit ("PS5", "4K", "M5") is a name or version: it is never changed and never counted.
const isWord = (w) => /[a-z]{2,}/i.test(w);
const hasDigit = (w) => /\d/.test(w);
const writtenInCaps = (w) => /^[A-Z]{2,}/.test(w);
// Capitals that no acronym list explains: "ALL", "ENDINGS" (but "POV", "VI" and the plural "NPCs" are known).
const unknownCaps = (w) => isWord(w) && !hasDigit(w) && writtenInCaps(w) && !isAcronym(w.replace(/[^A-Z0-9]/g, ''));
// Is the text shouted? Yes when more of its words are in unexplained capitals than in ordinary letters.
export const isShouted = (k) => {
  const words = tidy(k).split(' ');
  const caps = words.filter(unknownCaps).length;
  return caps > words.filter((w) => isWord(w) && !hasDigit(w) && !writtenInCaps(w)).length;
};
// Shouted capitals are calmed down ("ALL 15 ENDINGS" → "all 15 endings"). In a text that is not
// shouted, a word in capitals is there on purpose ("GTA 6 POV Gameplay", "BMW M5") and keeps it.
export const calm = (k) => {
  const shouted = isShouted(k);
  return tidy(k).split(' ').map((w) => (shouted && unknownCaps(w) ? w.replace(/[A-Z]/g, (c) => c.toLowerCase()) : w)).join(' ');
};
// What may stand between the main keyword and the rest of a title (": ", " - ", " | ").
const LEADING_SEPARATORS = /^[\s:|–—()*_~“”"-]+/; // the hyphen is last in the list on purpose: there it is a plain character

export function cleanTitle(t) {
  let s = tidy(String(t ?? '').replace(/[\r\n]+/g, ' ')
    .replace(/#+[\p{L}\p{N}_]+/gu, ' ')                      // hashtags never belong in a title
    .replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, '')); // no emoji
  s = s.replace(/^["“”'‘’`]+|["“”'‘’`]+$/g, '').trim();
  return s.replace(/\s+([,.;:!?])/g, '$1');
}

// Shorten a title to `max` characters at a word edge.
export function clipTitleTo(title, max = TITLE_RULES.max) {
  if (title.length <= max) return title;
  const head = title.slice(0, max + 1);
  const sp = head.lastIndexOf(' ');
  return (sp >= max * 0.5 ? head.slice(0, sp) : head.slice(0, max)).replace(/[\s,;:!?-]+$/g, '').trim();
}

export function titleCase(s) {
  return tidy(s).split(' ').map((w, i) => {
    if (i > 0 && SMALL.has(w.toLowerCase().replace(/[^a-z']/g, ''))) return w.toLowerCase();
    return /^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w;
  }).join(' ');
}

// Keep unmistakable spellings from the video's keywords: the main keyword exactly as written
// ("GTA 6", not "Gta 6") and brand-style words with a capital inside ("TikTok", "YouTube").
export function restoreKeywords(text, keywords) {
  let out = tidy(text);
  if (keywords.main) out = out.replace(new RegExp(`\\b${escapeRe(keywords.main)}\\b`, 'gi'), keywords.main);
  for (const k of keywords.focus || []) {
    for (const w of tidy(k).split(' ')) {
      if (!/[a-z][A-Z]/.test(w)) continue;
      out = out.replace(new RegExp(`\\b${escapeRe(w)}\\b`, 'gi'), w);
    }
  }
  return out;
}

// The main keyword the way it is written inside a title: ordinary words get a capital first
// letter, acronyms are written in capitals ("gta 6 endings" → "GTA 6 Endings").
export const keywordTitle = (main) => titleCase(tidy(main)).split(' ').map((w) => (/^[a-z0-9]{2,}$/i.test(w) && isAcronym(w.toUpperCase()) ? w.toUpperCase() : w)).join(' ');

// Put a main keyword in front of a title (used for hook titles, which are not file names).
// The keyword counts only as whole words: "AI" is not inside "again".
export function ensureKeyword(title, main) {
  const m = tidy(main);
  if (!m || new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(m)}(?![\\p{L}\\p{N}])`, 'iu').test(title)) return clipTitleTo(title);
  return clipTitleTo(`${keywordTitle(m)} ${title}`);
}

// The part of a title that comes after the main keyword (what the title says about the clip).
export function titleContent(title, main) {
  const m = tidy(main);
  return m && sameHead(tidy(title), m) ? tidy(title).slice(m.length).replace(LEADING_SEPARATORS, '').trim() : tidy(title);
}

// Every title gets the same shape: "<main keyword> - <what happens>".
// A keyword that sits further back is moved to the front; a colon after the keyword becomes
// " - " (file names cannot hold a colon, so title and file name stay identical).
export function shapeTitle(title, main, max = TITLE_RULES.max) {
  const m = tidy(main);
  if (!m) return clipTitleTo(tidy(title), max);
  const t = tidy(title);
  if (!t) return clipTitleTo(keywordTitle(m), max);
  let prefix = keywordTitle(m);
  let rest;
  if (sameHead(t, m)) {
    prefix = t.slice(0, m.length) || prefix;
    if (prefix === m) prefix = keywordTitle(m); // written exactly like the plain keyword → give it title capital letters
    rest = t.slice(m.length).replace(LEADING_SEPARATORS, '').trim();
  } else {
    // keyword somewhere else in the title: take it out of the tail and put it in front
    rest = t.replace(new RegExp(`\\s*\\b${escapeRe(m)}\\b`, 'gi'), ' ').replace(/\s+/g, ' ').trim()
      .replace(/(?:\s+\b(?:in|of|on|at|from|the|a|an|for|to|by|with|and|or))+[\s,]*$/i, '').replace(/[\s,]+$/, '').trim();
  }
  return clipTitleTo(rest ? `${prefix} - ${rest}` : prefix, max);
}

// The sentence that says the most (the one with the most words) among the given texts — used
// to build a plain title when there are several sources (what is said, what the picture shows).
export function bestSentence(sources) {
  const all = sources.filter(Boolean)
    .flatMap((t) => tidy(t).replace(/[[\](){}"*_]/g, ' ').split(/(?<=[.!?])\s+/).map((s) => s.trim()))
    .filter((s) => s.split(/\s+/).length >= 3);
  return all.sort((a, b) => b.split(/\s+/).length - a.split(/\s+/).length)[0] || tidy(sources.filter(Boolean).join(' '));
}

export const PLAIN_MIN_WORDS = 6; // fewer words than this say nothing about a clip ("Hey. Yeah. Okay.")
// A title does not end in a hanging small word ("…at Night and").
const DANGLING = new Set([...SMALL, 'am', 'are', 'was', 'were', 'be', 'been', 'being', 'that', 'this', 'these', 'those', 'then', 'than', 'there', 'here', 'into', 'onto', 'about']);
const bare = (w) => w.toLowerCase().replace(/[^a-z']/g, '');
const withoutDangling = (list) => {
  const out = [...list];
  while (out.length > 1 && DANGLING.has(bare(out.at(-1)))) out.pop();
  return out;
};

// A plain title built from a text's own words: the longest start of its fullest sentence that fits
// the title limit. Used only when the AI gives nothing usable. Returns '' when the text has too
// few words to say anything.
export function fallbackTitle(text, keywords) {
  let words = withoutDangling(bestSentence([text]).replace(/[.!?]+$/g, '').split(/\s+/).map((w) => w.replace(/[[\](){}"“”]/g, '')).filter(Boolean));
  // the whole title, never cut short: the length is checked here word by word
  const make = (list) => shapeTitle(restoreKeywords(titleCase(list.join(' ')), keywords), keywords.main, Infinity);
  while (words.length > PLAIN_MIN_WORDS && make(words).length > TITLE_RULES.max) words = withoutDangling(words.slice(0, -1));
  return words.length >= PLAIN_MIN_WORDS && make(words).length <= TITLE_RULES.max ? make(words) : '';
}

// For a clip with no speech and no picture description: an honest placeholder that still
// carries the keyword, so the file names stay unique until the owner gives it a real title.
export const untitledTitle = (main, n) => (tidy(main) ? `${keywordTitle(main)} - Moment ${n}` : `Clip ${n}`);

// The title as a file name: the same words; only what file names cannot contain (and emoji)
// are swapped. With the " - " shape this is the title itself.
export function fileStem(title, max = TITLE_RULES.stemMax) {
  let s = String(title ?? '').normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, '')
    .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '')
    .replace(/\s+/g, ' ').trim();
  let chars = Array.from(s);
  if (chars.length > max) {
    const head = chars.slice(0, max + 1).join('');
    const sp = head.lastIndexOf(' ');
    chars = Array.from(sp >= max * 0.6 ? head.slice(0, sp) : head.slice(0, max));
  }
  s = chars.join('').replace(/^[\s.]+|[\s.]+$/g, '').trim();
  if (!s) return 'clip';
  return WINDOWS_RESERVED.test(s) ? `_${s}` : s;
}

// The same title twice would mean the same file name twice: number the repeats — and shorten
// the title first when needed, so a numbered title never gets longer than the limit.
export function uniqueTitle(title, seen, max = TITLE_RULES.max) {
  let key = titleKey(title);
  if (!seen.has(key)) { seen.add(key); return title; }
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const candidate = `${clipTitleTo(title, max - suffix.length)}${suffix}`;
    key = titleKey(candidate);
    if (!seen.has(key)) { seen.add(key); return candidate; }
  }
}

// Is this title (ignoring case and punctuation) already on the used list?
export const isUsed = (title, seen) => seen.has(titleKey(title));

// Lower-case, de-duplicated tags that together stay under the tags-box limit.
export function cleanTags(list, maxChars = TAGS_MAX_CHARS) {
  const out = [];
  let size = 0;
  const items = (Array.isArray(list) ? list : String(list || '').split(',')).map((t) => tidy(String(t).replace(/^#/, '')).toLowerCase()).filter(Boolean);
  for (const t of items) {
    if (out.includes(t)) continue;
    const next = size + t.length + (out.length ? 2 : 0);
    if (next > maxChars || out.length >= 25) break;
    out.push(t);
    size = next;
  }
  return out;
}

// Hashtags have no spaces inside; every word keeps a capital first letter (#GTA6Endings, not
// #GTA6endings) and an acronym is spelled like in the main keyword (#GTA6AllEndings, not
// #Gta6AllEndings). At most three: the number YouTube shows above the title.
export function hashtagsFor(keywords) {
  const cap = (w) => (w ? w[0].toUpperCase() + w.slice(1) : '');
  const mainWords = tidy(keywords.main).split(' ').filter((w) => /^[A-Z0-9]{2,}$/.test(w));
  const spell = (w) => mainWords.find((m) => m.toLowerCase() === w.toLowerCase()) || w;
  const mk = (phrase) => `#${String(phrase).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N} ]/gu, '').split(' ').filter(Boolean).map((w) => cap(spell(w))).join('')}`;
  const out = [];
  for (const k of [keywords.main, ...(keywords.focus || []).slice(0, 3)]) {
    const h = mk(tidy(k));
    if (h.length > 1 && !out.some((x) => x.toLowerCase() === h.toLowerCase())) out.push(h);
    if (out.length >= 3) break;
  }
  return out;
}
