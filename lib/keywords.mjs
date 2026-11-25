// Keywords of a video: the main keyword (put first in every title) and focus keywords.
import { askLLM, parseJsonLoose } from './llm.mjs';
import { tidy, calm, isAcronym } from './titles.mjs';

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The main keyword when the AI gives none: the start of the video title. A file name that is
// only a date, a time or the word "recording" is no keyword at all.
const NAME_NOISE = new Set(['rec', 'recording', 'record', 'obs', 'capture', 'screen', 'stream', 'video', 'clip', 'untitled', 'copy', 'output', 'export', 'edit', 'render', 'replay', 'new', 'final', 'windows', 'gamebar', 'shadowplay', 'xsplit']);

export function fallbackKeywords(videoTitle) {
  const first = tidy(String(videoTitle).split(/\s[|\-–—]\s|\||:(?=\s)/)[0]).replace(/[()[\]{}"]/g, ' ');
  const realWords = first.split(/\s+/).filter((w) => w.length >= 3 && /[a-z]{3,}/i.test(w) && !NAME_NOISE.has(w.toLowerCase()));
  if (!realWords.length) return { main: '', focus: [] };
  const words = first.split(/\s+/).filter(Boolean);
  return { main: calm(tidy((words.length > 4 ? words.slice(0, 3) : words).join(' '))).slice(0, 30), focus: [] };
}

// A keyword is spelled the way the video title spells it ("GTA 6", not "gta 6" or "Gta 6").
function spellLikeTitle(keyword, videoTitle) {
  const m = tidy(videoTitle).match(new RegExp(`\\b${escapeRe(tidy(keyword))}\\b`, 'i'));
  return calm(m ? m[0] : tidy(keyword));
}

// Inside focus keywords ordinary words are lower case, acronyms are written in capitals
// ("asmr" → "ASMR", and "VI" or "POV" stay as the AI wrote them), brand-style words keep their
// spelling ("TikTok") and the main keyword is spelled like the main keyword. A keyword that is
// itself shouted ("ALL ENDINGS") is calmed first.
function calmKey(keyword, main) {
  const form = (w) => {
    if (/[a-z][A-Z]/.test(w)) return w; // brand style ("TikTok") keeps its spelling
    if (/^[a-z0-9]{2,}$/i.test(w) && isAcronym(w.toUpperCase())) return w.toUpperCase(); // a known acronym is written in capitals ("asmr" → "ASMR")
    return /[A-Z]/.test(w.slice(1)) ? w : w.toLowerCase(); // other capitals after the first letter are a name ("VI", "NPCs"); all else is lower case
  };
  const lower = calm(tidy(keyword)).split(' ').map(form).join(' ');
  return main ? lower.replace(new RegExp(`\\b${escapeRe(main)}\\b`, 'gi'), main) : lower;
}

const cleanKey = (k) => String(k ?? '').replace(/^#/, '').replace(/^["'“”]+|["'“”]+$/g, '');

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
    const main = spellLikeTitle(cleanKey(out?.main), videoTitle).slice(0, 40);
    const focus = [...new Set((Array.isArray(out?.focus) ? out.focus : []).map((f) => calmKey(cleanKey(f), main)).filter((f) => f.length >= 3))].slice(0, 8);
    if (main.length >= 2) return { main, focus };
  } catch (e) {
    log(`The keyword step did not answer (${String(e.message).slice(0, 80)}) — using the first words of the video title.`);
  }
  return base;
}
