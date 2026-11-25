// Writing the titles, hook titles, descriptions and tags for a job's clips — with every
// answer from the AI checked against the title rules (lib/titles.mjs).
import { askLLM, parseJsonLoose } from './llm.mjs';
import { fmtTime } from './tools.mjs';
import {
  TITLE_RULES, ALT_TITLES, ALT_ASKED, BATCH, tidy, cleanTitle, ensureKeyword, shapeTitle, titleContent,
  fallbackTitle, bestSentence, fileStem, uniqueTitle, isUsed, cleanTags, hashtagsFor, untitledTitle,
} from './titles.mjs';

const timeRange = (clip) => `${fmtTime(clip.start)}-${fmtTime(clip.end)}`;

// Check one AI answer against every title rule. Anything unusable is replaced by a plain title
// built from the clip's own words — the sentence that says the most, whether it was said or
// seen (or, for a clip with no speech and no picture, a placeholder).
export function fixItem(raw, clip, keywords, videoTitle, seenTitles) {
  const main = keywords.main;
  const draft = cleanTitle(raw?.title);
  const shaped = shapeTitle(draft, main);
  // usable = says enough about the clip, and is not shorter than the minimum once shaped
  let title = titleContent(draft, main).length >= 10 && shaped.length >= TITLE_RULES.min ? shaped : '';
  let fallback = false;
  let untitled = false;
  if (!title) {
    title = fallbackTitle(bestSentence([clip.text, clip.visual]), keywords);
    fallback = !!title;
    if (!title) { title = untitledTitle(main, clip.untitledNumber || 1); untitled = true; }
  }
  title = uniqueTitle(title, seenTitles);

  const altTitles = [];
  for (const alt of (Array.isArray(raw?.alt_titles) ? raw.alt_titles : []).map((t) => ensureKeyword(cleanTitle(t), main))) {
    if (titleContent(alt, main).length < 6 || alt.toLowerCase() === title.toLowerCase() || isUsed(alt, seenTitles)) continue; // too short, same as the title, or already used
    altTitles.push(uniqueTitle(alt, seenTitles));
    if (altTitles.length >= ALT_TITLES) break;
  }

  let description = tidy(raw?.description).slice(0, 700);
  if (description.length < 20) description = `Clip from "${videoTitle}" at ${timeRange(clip)}.${clip.visual ? ` ${clip.visual}` : ''}`;
  // the main keyword is always among the tags, so it is put first
  const tags = cleanTags([main.toLowerCase(), ...(Array.isArray(raw?.tags) ? raw.tags : []), ...(keywords.focus || []).map((k) => k.toLowerCase())].filter(Boolean));
  return { title, fileStem: fileStem(title), altTitles, description, tags, hashtags: hashtagsFor(keywords), fallback, untitled };
}

// Titles for every clip, in the same order as `clips`.
export async function writeTitles({ videoTitle, keywords, clips, llm = askLLM, log = () => {}, setPhase = () => {} }) {
  const seenTitles = new Set();
  const seenStems = new Set();
  const items = [];
  // clips with neither speech nor a picture description get numbered placeholders
  let unnamed = 0;
  const prepared = clips.map((c) => (c.text || c.visual ? c : { ...c, untitledNumber: ++unnamed }));

  for (let b = 0; b < prepared.length; b += BATCH) {
    const batch = prepared.slice(b, b + BATCH);
    const label = `clips ${b + 1}-${b + batch.length} of ${prepared.length}`;
    setPhase(`writing titles (${label})`);
    const clipLines = batch.map((c, i) => `${b + i + 1}. [${timeRange(c)}]${c.untitledNumber ? ' (no speech and no picture description)' : ''}\n   Said: "${tidy(c.text).slice(0, 600) || '(no clear speech)'}"\n   Picture: ${c.visual || '(not looked at)'}`).join('\n\n');
    const hasMain = !!keywords.main;
    const user = `VIDEO TITLE: "${videoTitle}"
MAIN KEYWORD: ${hasMain ? `"${keywords.main}"` : '(none — this video has no fixed keyword)'}
FOCUS KEYWORDS: ${keywords.focus.map((k) => `"${k}"`).join(', ') || '(none)'}

For every clip below, use ONLY the facts in its "Said" and "Picture" lines and write:
- "title": ${TITLE_RULES.idealMin}-${TITLE_RULES.max} characters, never more than ${TITLE_RULES.max}. ${hasMain ? 'Start with the MAIN KEYWORD, spelled exactly as given, then " - " and what happens in THIS clip.' : 'Name the game, place or topic of the clip.'} Write what happens in clear, exciting words (Title Case). No hashtags, no quotes around it, no emoji, no shouting in capitals (acronyms keep their capitals), nothing that is not in the facts.
- "alt_titles": ${ALT_ASKED} more hook titles, 30-${TITLE_RULES.max} characters each, each a different angle (curiosity, reaction, warning, list)${hasMain ? ' and each containing the MAIN KEYWORD' : ''}.
- "description": 2-3 short sentences, at most 400 characters, saying what the clip shows; end with 3 to 5 hashtags (no spaces inside a hashtag).
- "tags": 12 to 18 lower-case search tags, most specific first, each built from a focus keyword where it fits.
All titles must be different from each other.
Return ONLY JSON: {"clips":[{"title":"...","alt_titles":["..."],"description":"...","tags":["..."]}]} with exactly ${batch.length} clips, in the same order.

CLIPS:
${clipLines}`;
    let raw = [];
    let problem = '';
    const ask = async () => {
      raw = [];
      problem = '';
      try {
        const out = parseJsonLoose(await llm(user, { maxTokens: 6000, log, timeoutMs: 240000 }));
        raw = Array.isArray(out?.clips) ? out.clips : [];
        if (!raw.length) problem = 'The AI returned no titles.';
      } catch (e) {
        problem = String(e.message).slice(0, 80);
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
    // No answer at all (or an unreadable one), or mostly unusable titles: ask ONCE more before
    // plain titles are used. A single bad answer must never decide the titles.
    if (!raw.length || fallbackCount(built.items) > batch.length / 2) {
      log(!raw.length ? `The title writer did not answer for ${label} (${problem}) — asking once more…` : `Most titles for ${label} broke the rules — asking once more…`);
      await ask();
      const again = build();
      const keepFirst = !raw.length && fallbackCount(built.items) <= fallbackCount(again.items);
      if (!keepFirst && fallbackCount(again.items) <= fallbackCount(built.items)) built = again;
      if (!raw.length) log(`The title writer still did not answer for ${label} (${problem}) — using plain titles from the clip.`);
    }
    for (const k of built.seen) seenTitles.add(k);
    for (const f of built.items) {
      f.fileStem = uniqueTitle(f.fileStem, seenStems, TITLE_RULES.stemMax);
      items.push(f);
    }
  }
  return items;
}
