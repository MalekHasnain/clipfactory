// Keyword titles and upload packs — the video file's name IS the title.
// Title rules come from the research of 2026-11-25: hard limit 100 characters, but phones cut
// Shorts titles at about 40 — so the main keyword goes first and titles stay at or under 60.
import { askLLM, parseJsonLoose } from './llm.mjs';
import { fmtTime } from './tools.mjs';

export const TITLE_RULES = { idealMin: 30, max: 60, hardMax: 100, stemMax: 90 };
export const TAGS_MAX_CHARS = 480; // YouTube's tags box holds about 500 characters in total
export const ALT_TITLES = 4;
export const BATCH = 8;

const tidy = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const SMALL = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'nor', 'for', 'so', 'yet', 'in', 'on', 'at', 'to', 'of', 'by', 'with', 'vs', 'as', 'is', 'it']);
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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

export function ensureKeyword(title, main) {
  const m = tidy(main);
  if (!m || title.toLowerCase().includes(m.toLowerCase())) return title;
  return clipTitleTo(`${m} ${title}`);
}

export function titleCase(s) {
  return tidy(s).split(' ').map((w, i) => {
    if (i > 0 && SMALL.has(w.toLowerCase().replace(/[^a-z']/g, ''))) return w.toLowerCase();
    return /^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w;
  }).join(' ');
}

// Keep unmistakable spellings from the video's keywords: the main keyword exactly as written
// ("GTA 6", not "Gta 6") and brand-style words with a capital inside ("TikTok", "YouTube").
// Ordinary words keep the title's own capital letters.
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

// A word written in capitals with four or more letters in a video title ("ALL ENDINGS") is an
// ordinary word that was shouted, not an acronym like GTA — it is calmed down.
const calmWord = (w) => (/^[A-Z]{4,}$/.test(w) ? w.toLowerCase() : w);
const calm = (k) => tidy(k).split(' ').map(calmWord).join(' ');

// A keyword is spelled the way the video title spells it ("GTA 6", not "gta 6" or "Gta 6").
function spellLikeTitle(keyword, videoTitle) {
  const m = tidy(videoTitle).match(new RegExp(`\\b${escapeRe(tidy(keyword))}\\b`, 'i'));
  return calm(m ? m[0] : tidy(keyword));
}

// Inside focus keywords ordinary words are lower case and brand-style words keep their spelling;
// the main keyword inside them is spelled like the main keyword.
function calmKey(keyword, main) {
  const lower = tidy(keyword).split(' ').map((w) => (/[a-z][A-Z]/.test(w) ? w : w.toLowerCase())).join(' ');
  return main ? lower.replace(new RegExp(`\\b${escapeRe(main)}\\b`, 'gi'), main) : lower;
}

// A plain title built from the clip's own words — used only when the AI gives nothing usable.
export function fallbackTitle(text, keywords, max = TITLE_RULES.max) {
  const sentences = tidy(text).replace(/[[\](){}"*_]/g, ' ').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.split(/\s+/).length >= 3);
  const best = sentences.sort((a, b) => b.split(/\s+/).length - a.split(/\s+/).length)[0] || tidy(text);
  const words = best.replace(/[.!?]+$/g, '').split(/\s+/).filter(Boolean);
  for (let n = words.length; n >= 3; n--) {
    const t = ensureKeyword(restoreKeywords(titleCase(words.slice(0, n).join(' ')), keywords), keywords.main);
    if (t.length <= max) return t;
  }
  return clipTitleTo(`${keywords.main} ${best}`.trim(), max);
}

// The title as a file name: same words; only what file names cannot contain (and emoji) are swapped.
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

const normKey = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Same title twice would mean the same file name twice — number the repeats.
export function uniqueValue(value, seen) {
  let key = normKey(value);
  if (!seen.has(key)) { seen.add(key); return value; }
  for (let n = 2; ; n++) {
    const v = `${value} ${n}`;
    key = normKey(v);
    if (!seen.has(key)) { seen.add(key); return v; }
  }
}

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

// Hashtags have no spaces inside; words keep a capital first letter (#GTA6Endings reads better
// than #GTA6endings) and there are at most three — the number YouTube shows above the title.
export function hashtagsFor(keywords) {
  const word = (w) => (w ? w[0].toUpperCase() + w.slice(1) : '');
  const mk = (s) => `#${String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N} ]/gu, '').split(' ').filter(Boolean).map(word).join('')}`;
  const out = [];
  for (const k of [keywords.main, ...(keywords.focus || []).slice(0, 2)]) {
    const h = mk(tidy(k));
    if (h.length > 1 && !out.some((x) => x.toLowerCase() === h.toLowerCase())) out.push(h);
  }
  return out.slice(0, 3);
}

export function packText(item, clip, videoTitle) {
  const said = clip.text ?? clip.said;
  return [
    'TITLE (the video file has this same name — paste it as the YouTube title)',
    item.title,
    '',
    'MORE HOOK TITLES (other options to test)',
    item.altTitles.map((t, i) => `${i + 1}. ${t}`).join('\n') || '(none)',
    '',
    'DESCRIPTION',
    item.description,
    '',
    'TAGS (paste into the YouTube tags box — kept under 500 characters)',
    item.tags.join(', ') || '(none)',
    '',
    'HASHTAGS (no spaces inside — the first three show above the title)',
    item.hashtags.join(' ') || '(none)',
    '',
    'CLIP FACTS',
    `Source video: ${videoTitle}`,
    `Time in the source video: ${fmtTime(clip.start)} - ${fmtTime(clip.end)}`,
    said ? `What is said: "${tidy(said).slice(0, 500)}"` : 'What is said: (no clear speech in this clip)',
    clip.visual ? `What the picture shows: ${clip.visual}` : null,
    clip.reason ? `Why the AI picked this moment: ${clip.reason}` : null,
    '',
  ].filter((l) => l !== null).join('\n');
}

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
export function packCsv(rows) {
  const head = ['file', 'title', 'alt titles', 'description', 'tags', 'hashtags', 'start', 'end', 'source video'];
  const lines = rows.map((r) => [r.file, r.title, r.altTitles.join(' | '), r.description, r.tags.join(', '), r.hashtags.join(' '), fmtTime(r.start), fmtTime(r.end), r.videoTitle].map(csvCell).join(','));
  return [head.map(csvCell).join(','), ...lines].join('\n') + '\n';
}

// Words that only say "this is a recording file" — they are no keyword.
const NAME_NOISE = new Set(['rec', 'recording', 'record', 'obs', 'capture', 'screen', 'stream', 'video', 'clip', 'untitled', 'copy', 'output', 'export', 'edit', 'render', 'replay', 'new', 'final', 'windows', 'gamebar', 'shadowplay', 'xsplit']);

export function fallbackKeywords(videoTitle) {
  const first = tidy(String(videoTitle).split(/\s[|\-–—]\s|\||:(?=\s)/)[0]).replace(/[()[\]{}"]/g, ' ');
  // a file name that is only a date, time or "recording" ("2026-11-19 20-00-00") is no keyword at all
  const realWords = first.split(/\s+/).filter((w) => w.length >= 3 && /[a-z]{3,}/i.test(w) && !NAME_NOISE.has(w.toLowerCase()));
  if (!realWords.length) return { main: '', focus: [] };
  const words = first.split(/\s+/).filter(Boolean);
  return { main: calm(tidy((words.length > 4 ? words.slice(0, 3) : words).join(' '))).slice(0, 30) || 'video', focus: [] };
}

// `context` = the start of what is said in the video; it is used when the title is only a file name.
export async function extractKeywords({ videoTitle, description = '', tags = [], context = '', llm = askLLM, log = () => {} }) {
  const base = fallbackKeywords(videoTitle);
  try {
    const user = `Find the main search keyword and the focus keywords of a video.
VIDEO TITLE: "${videoTitle}"
START OF THE DESCRIPTION: "${tidy(description).slice(0, 500)}"
VIDEO TAGS: ${tags.slice(0, 15).join(', ') || '(none)'}${context ? `\nSTART OF WHAT IS SAID IN THE VIDEO: "${tidy(context).slice(0, 700)}"` : ''}

The title may be only a file name (often just a date). When the title gives no real topic, take the keywords from what the video is about.
Return ONLY JSON: {"main":"the keyword people search for most (1-3 words)","focus":["5 to 8 more specific phrases from the title, description, tags or the topic, most important first"]}`;
    const out = parseJsonLoose(await llm(user, { maxTokens: 600, log, system: 'You are a YouTube SEO keyword specialist. You answer with ONLY valid JSON, no other text.' }));
    const cleanKey = (k) => String(k ?? '').replace(/^#/, '').replace(/^["'“”]+|["'“”]+$/g, '');
    const main = spellLikeTitle(cleanKey(out?.main), videoTitle).slice(0, 40);
    const focus = [...new Set((Array.isArray(out?.focus) ? out.focus : []).map((f) => calmKey(cleanKey(f), main)).filter((f) => f.length >= 3))].slice(0, 8);
    if (main.length >= 2) return { main, focus };
  } catch (e) {
    log(`The keyword step did not answer (${String(e.message).slice(0, 80)}) — using the first words of the video title.`);
  }
  return base;
}

// Check one AI answer against the rules; anything unusable is replaced by a plain title from the clip itself.
export function fixItem(raw, clip, keywords, videoTitle, seenTitles) {
  const source = clip.text || clip.visual || '';
  let title = ensureKeyword(clipTitleTo(cleanTitle(raw?.title)), keywords.main);
  let fallback = false;
  if (title.length < 12) { title = fallbackTitle(source, keywords); fallback = true; }
  title = uniqueValue(title, seenTitles);
  const altTitles = [];
  for (const alt of (Array.isArray(raw?.alt_titles) ? raw.alt_titles : []).map((t) => ensureKeyword(clipTitleTo(cleanTitle(t)), keywords.main))) {
    if (alt.length < 12 || alt.toLowerCase() === title.toLowerCase() || seenTitles.has(normKey(alt))) continue; // too short, same as the title, or already used
    altTitles.push(uniqueValue(alt, seenTitles));
    if (altTitles.length >= ALT_TITLES) break;
  }
  let description = tidy(raw?.description).slice(0, 700);
  if (description.length < 20) description = `Clip from "${videoTitle}" at ${fmtTime(clip.start)}-${fmtTime(clip.end)}.${clip.visual ? ` ${clip.visual}` : ''}`;
  const tags = cleanTags([
    ...(Array.isArray(raw?.tags) ? raw.tags : []),
    keywords.main.toLowerCase(), ...(keywords.focus || []).map((k) => k.toLowerCase()),
  ]);
  return { title, fileStem: fileStem(title), altTitles, description, tags, hashtags: hashtagsFor(keywords), fallback };
}

// Titles, hook titles, descriptions and tags for every clip (same order as `clips`).
export async function writeTitles({ videoTitle, keywords, clips, llm = askLLM, log = () => {}, setPhase = () => {} }) {
  const seenTitles = new Set();
  const seenStems = new Set();
  const items = [];
  for (let b = 0; b < clips.length; b += BATCH) {
    const batch = clips.slice(b, b + BATCH);
    const label = `clips ${b + 1}-${b + batch.length} of ${clips.length}`;
    setPhase(`writing titles (${label})`);
    const clipLines = batch.map((c, i) => `${b + i + 1}. [${fmtTime(c.start)}-${fmtTime(c.end)}]\n   Said: "${tidy(c.text).slice(0, 600) || '(no clear speech)'}"\n   Picture: ${c.visual || '(not looked at)'}`).join('\n\n');
    const hasMain = !!keywords.main;
    const user = `VIDEO TITLE: "${videoTitle}"
MAIN KEYWORD: ${hasMain ? `"${keywords.main}"` : '(none — this video has no fixed keyword)'}
FOCUS KEYWORDS: ${keywords.focus.map((k) => `"${k}"`).join(', ') || '(none)'}

For every clip below, use ONLY the facts in its "Said" and "Picture" lines and write:
- "title": ${TITLE_RULES.idealMin}-${TITLE_RULES.max} characters, never more than ${TITLE_RULES.max}. ${hasMain ? 'Put the MAIN KEYWORD in the first 3 words, spelled exactly as given.' : 'Name the game, place or topic of the clip.'} Say what happens in THIS clip in clear, exciting words (Title Case). No hashtags, no quotes around it, no emoji, no shouting in capitals (acronyms keep their capitals), nothing that is not in the facts.
- "alt_titles": ${ALT_TITLES} more hook titles, 30-${TITLE_RULES.max} characters each, each a different angle (curiosity, reaction, warning, list)${hasMain ? ' and each containing the MAIN KEYWORD' : ''}.
- "description": 2-3 short sentences, at most 400 characters, saying what the clip shows; end with 3 to 5 hashtags (no spaces inside a hashtag).
- "tags": 12 to 18 lower-case search tags, most specific first, each built from a focus keyword where it fits.
All titles must be different from each other.
Return ONLY JSON: {"clips":[{"title":"...","alt_titles":["..."],"description":"...","tags":["..."]}]} with exactly ${batch.length} clips, in the same order.

CLIPS:
${clipLines}`;
    let raw = [];
    const ask = async () => {
      try {
        const out = parseJsonLoose(await llm(user, { maxTokens: 6000, log, timeoutMs: 240000 }));
        raw = Array.isArray(out?.clips) ? out.clips : [];
      } catch (e) {
        raw = [];
        log(`The title writer did not answer for ${label} (${String(e.message).slice(0, 80)}) — using plain titles from the clip text.`);
      }
    };
    // Each attempt is checked against the titles of earlier clips only (a copy of the list),
    // so a rejected attempt leaves no trace.
    const build = () => {
      const seen = new Set(seenTitles);
      return { items: batch.map((c, i) => fixItem(raw[i], c, keywords, videoTitle, seen)), seen };
    };
    const fallbackCount = (list) => list.filter((f) => f.fallback).length;
    await ask();
    let built = build();
    if (raw.length && fallbackCount(built.items) > batch.length / 2) {
      log(`Most titles for ${label} broke the rules — asking once more…`);
      await ask();
      const again = build();
      if (fallbackCount(again.items) <= fallbackCount(built.items)) built = again;
    }
    for (const k of built.seen) seenTitles.add(k);
    for (const f of built.items) {
      f.fileStem = uniqueValue(f.fileStem, seenStems);
      items.push(f);
    }
  }
  return items;
}
