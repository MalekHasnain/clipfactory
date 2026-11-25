// Writing the titles, hook titles, descriptions and tags for a job's clips — with every
// answer from the AI checked against the title rules (lib/titles.mjs).
import { askLLM, parseJsonLoose } from './llm.mjs';
import { fmtTime } from './tools.mjs';
import {
  TITLE_RULES, ALT_TITLES, ALT_ASKED, BATCH, tidy, cleanTitle, ensureKeyword, shapeTitle, titleContent,
  fallbackTitle, fileStem, uniqueTitle, isUsed, cleanTags, hashtagsFor, untitledTitle, titleKey,
} from './titles.mjs';

const timeRange = (clip) => `${fmtTime(clip.start)}-${fmtTime(clip.end)}`;

// Subtitle lines as stored: "[00:05] Get in the car" — for a title only the words are wanted.
const withoutTimes = (s) => (s ? String(s).replace(/^\[\d+(?::\d{2}){1,2}\] ?/gm, '') : s);

// Check one AI answer against every title rule. Anything unusable is replaced by a plain title
// built from the clip's own words — what is said when that says enough, else what the picture
// shows — or, for a clip with neither, by a numbered placeholder. `counter.n` numbers those
// placeholders (it counts on across the clips).
export function fixItem(raw, clip, keywords, videoTitle, seenTitles, counter = { n: 0 }) {
  const main = keywords.main;
  const draft = cleanTitle(raw?.title);
  const shaped = shapeTitle(draft, main);
  // usable = says enough about the clip, and is not shorter than the minimum once shaped
  let title = titleContent(draft, main).length >= 10 && shaped.length >= TITLE_RULES.min ? shaped : '';
  let fallback = false;
  let untitled = false;
  if (!title) {
    // a plain title: first the exact on-screen subtitles (without their times), else what was heard, else what the picture shows
    title = fallbackTitle(withoutTimes(clip.subtitles), keywords) || fallbackTitle(clip.text, keywords) || fallbackTitle(clip.visual, keywords);
    fallback = !!title;
    if (!title) { title = untitledTitle(main, clip.untitledNumber || ++counter.n); untitled = true; }
  }
  // A file name cannot hold ? " : / \ * < > | — so the title never holds them either: the title IS the file name.
  title = uniqueTitle(fileStem(title), seenTitles);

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

// Titles for every clip, in the same order as `clips`. `used` = titles that are already taken
// (the other clips of the job, when only some clips get new titles).
export async function writeTitles({ videoTitle, keywords, clips, llm = askLLM, log = () => {}, setPhase = () => {}, used = [] }) {
  const seenTitles = new Set(used.map(titleKey)); // the same comparison every title gets
  const seenStems = new Set();
  const items = [];
  let unnamed = 0; // clips so far that got a numbered placeholder ("Moment n")

  for (let b = 0; b < clips.length; b += BATCH) {
    const batch = clips.slice(b, b + BATCH);
    const label = batch.length === 1 ? `clip ${b + 1} of ${clips.length}` : `clips ${b + 1}-${b + batch.length} of ${clips.length}`;
    setPhase(`writing titles (${label})`);
    const clipLines = batch.map((c, i) => `${b + i + 1}. [${timeRange(c)}]${c.text || c.visual || c.subtitles ? '' : ' (no speech and no picture description)'}\n   Said: "${tidy(c.text).slice(0, 600) || '(no clear speech)'}"\n   Picture: ${c.visual || '(not looked at)'}${c.subtitles ? `\n   On-screen subtitles (the exact words written in the picture — when given, they are more reliable than "Said"):\n${String(c.subtitles).slice(0, 1800)}` : ''}`).join('\n\n');
    const hasMain = !!keywords.main;
    const user = `VIDEO TITLE: "${videoTitle}"
MAIN KEYWORD: ${hasMain ? `"${keywords.main}"` : '(none — this video has no fixed keyword)'}
FOCUS KEYWORDS: ${keywords.focus.map((k) => `"${k}"`).join(', ') || '(none)'}

For every clip below, use ONLY the facts in its "Said", "Picture" and (when given) "On-screen subtitles" lines and write:
When a clip has "On-screen subtitles", they are the exact words that were said: trust them over "Said" whenever the two differ. A stray line that is clearly the channel's own banner (subscribe, like) or a menu is not dialogue — ignore it.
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
      const counter = { n: unnamed }; // placeholders count on from the earlier clips
      return { items: batch.map((c, i) => fixItem(raw[i], c, keywords, videoTitle, seen, counter)), seen, last: counter.n };
    };
    const fallbackCount = (list) => list.filter((f) => f.fallback).length;
    await ask();
    let built = build();
    const firstEmpty = !raw.length;
    // No answer at all (or an unreadable one), or mostly unusable titles: ask ONCE more before
    // plain titles are used. A single bad answer must never decide the titles.
    if (firstEmpty || fallbackCount(built.items) > batch.length / 2) {
      log(firstEmpty ? `The title writer did not answer for ${label} (${problem}) — asking once more…` : `Most titles for ${label} broke the rules — asking once more…`);
      await ask();
      const again = build();
      if (!raw.length) {
        log(firstEmpty
          ? `The title writer still did not answer for ${label} (${problem}) — using plain titles from the clip.`
          : `The title writer did not answer the second time for ${label} (${problem}) — keeping the usable titles from its first answer.`);
      } else if (firstEmpty || fallbackCount(again.items) <= fallbackCount(built.items)) {
        built = again;
      } else {
        log(`The second answer for ${label} was worse than the first — keeping the first.`);
      }
    }
    unnamed = built.last;
    for (const k of built.seen) seenTitles.add(k);
    for (const f of built.items) {
      f.fileStem = uniqueTitle(f.fileStem, seenStems, TITLE_RULES.stemMax);
      items.push(f);
    }
  }
  // said plainly on screen: which titles were not written by the AI
  const plain = items.filter((f) => f.fallback).length;
  const none = items.filter((f) => f.untitled).length;
  const parts = [
    plain ? `${plain} ${plain === 1 ? "got a title built from the clip's own words — check it" : "got titles built from the clips' own words — check these"}` : '',
    none ? `${none} ${none === 1 ? 'got "Moment n" and needs' : 'got "Moment n" and need'} a title of your own` : '',
  ].filter(Boolean);
  if (parts.length) log(`NOTE: the AI wrote no usable title for ${plain + none} of ${items.length} clip${plain + none === 1 ? '' : 's'}: ${parts.join('; ')}.`);
  return items;
}
