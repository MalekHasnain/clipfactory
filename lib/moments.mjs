// Where the AI looks for the best moments — and how the asked clip count is honoured.
import { snapClip, removeOverlaps, maxClipsFor, shortfallNote, countQuietMinutes } from './clips.mjs';
import { toLines, fmtStamp, countWords } from './transcribe.mjs';
import { askLLM, parseJsonLoose } from './llm.mjs';
import { fmtTime } from './tools.mjs';

export const WINDOW_CHARS = 15000; // transcript text per AI call
export const MAX_PER_CALL = 10;    // moments asked per call — short answers stay accurate
export const MIN_WORDS_IN_PART = 40; // less speech than this in one part = music/game sound only

// How many parts the transcript is cut into, and how many moments to ask for in each.
export function planWindows(totalChars, wanted, lineCount) {
  const count = Math.min(Math.max(1, lineCount || 1), Math.max(1, Math.ceil(totalChars / WINDOW_CHARS), Math.ceil(wanted / 8)));
  const perWindow = Math.min(MAX_PER_CALL, Math.max(3, Math.ceil((wanted * 1.6) / count)));
  return { count, perWindow };
}

// Split the transcript lines into `count` neighbouring parts of about equal length:
// each part ends at the first line that crosses its ideal share of the text.
export function splitLines(lines, count) {
  const total = lines.reduce((n, l) => n + l.text.length + 1, 0);
  const out = [];
  let buf = [];
  let cum = 0;
  for (let i = 0; i < lines.length; i++) {
    buf.push(lines[i]);
    cum += lines[i].text.length + 1;
    const partsLeft = count - out.length - 1; // parts that still need at least one line each
    if (partsLeft > 0 && lines.length - i - 1 >= partsLeft && cum >= (total / count) * (out.length + 1)) { out.push(buf); buf = []; }
  }
  if (buf.length) out.push(buf);
  return out;
}

// A part with almost no speech (music, game sound) is where invented text comes from — it is skipped.
export function quietPart(words, totalWords, parts) { return parts > 1 && totalWords >= 200 && words < MIN_WORDS_IN_PART; }

// `requested` is the number the owner asked for; `wanted` is the goal after the video length cap.
export async function pickMoments({ videoTitle, segments, duration, wanted, requested: requestedOpt, minLen, maxLen, log = () => {}, setPhase = () => {}, llm = askLLM }) {
  const requested = requestedOpt ?? wanted;
  const limit = maxClipsFor(duration, minLen);
  wanted = Math.min(wanted, limit);
  const none = (why) => ({ clips: [], requested, made: 0, notice: why, stats: { parts: 0, quietParts: 0, candidates: 0, rounds: 0 } });
  const lines = toLines(segments);
  if (!lines.length || wanted < 1) return none(`No separate moments of ${minLen}-${maxLen} seconds fit in this video.`);

  const hours = duration >= 3600;
  const { count, perWindow } = planWindows(lines.reduce((n, l) => n + l.text.length + 1, 0), wanted, lines.length);
  const groups = splitLines(lines, count);
  const totalWords = lines.reduce((n, l) => n + l.text.split(/\s+/).length, 0);
  const windows = groups.map((g, i) => {
    const words = g.reduce((n, l) => n + l.text.split(/\s+/).length, 0);
    return {
      i, count: groups.length, lines: g,
      lo: Math.max(0, Math.floor(g[0].t - 5)),
      hi: Math.min(duration, Math.ceil(g[g.length - 1].t + 30)),
      words,
      quiet: quietPart(words, totalWords, groups.length),
    };
  });
  // Parts with almost no speech are skipped.
  const active = windows.filter((w) => !w.quiet);
  const quietParts = windows.length - active.length;
  if (!active.length) return none('This video has almost no speech, so the AI has nothing to judge moments by.');
  log(`Looking for moments in ${active.length} of ${windows.length} parts of the transcript…`);
  if (quietParts) log(`${quietParts} part${quietParts === 1 ? ' has' : 's have'} almost no speech (music or game sound only) — skipped.`);
  setPhase(`finding moments (part 1 of ${windows.length})`);

  const candidates = [];
  let lastError = null;
  const failed = new Set(); // parts whose last question the AI service did not answer
  const askWindow = async (win, n) => {
    setPhase(`finding moments (part ${win.i + 1} of ${windows.length})`);
    const taken = candidates.filter((c) => c.part === win.i);
    const text = win.lines.map((l) => `${fmtStamp(l.t, hours)} ${l.text}`).join('\n');
    const user = `You are choosing moments for short viral clips from part ${win.i + 1} of ${win.count} of the video "${videoTitle}".
This part covers ${fmtTime(win.lo)} to ${fmtTime(win.hi)} of the video (each line starts with its [time]).

Find ${n} of the BEST moments in THIS part for short clips.
Rules:
- each moment is ${minLen}-${maxLen} seconds long
- start_s and end_s are seconds from the start of the whole video, between ${Math.round(win.lo)} and ${Math.round(win.hi)}
- moments must not overlap each other
- choose only where people really say something meaningful: story, an argument, a reveal, strong emotion, a funny line. Ignore lone words such as "Hey", "Yeah", "Okay" and sound tags.
- prefer moments that make sense on their own
${taken.length ? `- these ranges are already chosen, do not use them: ${taken.map((t) => `${fmtTime(t.start)}-${fmtTime(t.end)}`).join(', ')}\n` : ''}Return ONLY JSON: {"clips":[{"start_s":number,"end_s":number,"reason":"one short sentence","score":1}]}
(score = 1 to 10, how good a short it makes)

TRANSCRIPT OF THIS PART:
${text}`;
    try {
      const out = parseJsonLoose(await llm(user, { maxTokens: 2000, log }));
      failed.delete(win.i);
      let added = 0;
      for (const c of Array.isArray(out?.clips) ? out.clips : []) {
        const start = Number(c?.start_s);
        const end = Number(c?.end_s);
        if (![start, end].every(Number.isFinite) || start < win.lo - 1 || start > win.hi || end <= start) continue;
        if (countWords(segments, start, Math.min(end, start + maxLen)) < 3) continue; // nothing real is said here
        const clip = snapClip(start, end, segments, duration, minLen, maxLen);
        if (!clip) continue;
        const score = Math.min(10, Math.max(1, Number(c.score) || 5));
        const hit = candidates.find((k) => clip.start < k.end && k.start < clip.end);
        if (hit) {
          // same moment twice, or two moments that touch: the better scored one is kept
          if (score > hit.score) Object.assign(hit, clip, { score, reason: String(c.reason || '').slice(0, 240) });
          continue;
        }
        candidates.push({ ...clip, score, reason: String(c.reason || '').slice(0, 240), part: win.i });
        added++;
      }
      return added;
    } catch (e) {
      lastError = e;
      failed.add(win.i);
      log(`Part ${win.i + 1}: the AI did not answer (${String(e.message).slice(0, 90)}) — continuing with the other parts.`);
      return 0;
    }
  };

  // Round 1 asks every part; more rounds only while clips are still missing.
  let round = 0;
  let added = 0;
  do {
    round++;
    const per = round === 1 ? perWindow : Math.min(MAX_PER_CALL, Math.max(2, Math.ceil((wanted - candidates.length) / active.length) + 1));
    added = 0;
    for (const win of active) added += await askWindow(win, per);
    if (candidates.length < wanted && added) log(`Still short of ${wanted} moments — asking again for more (${candidates.length} found so far)…`);
  } while (candidates.length < wanted && added > 0 && round < 4);
  if (!candidates.length) throw lastError || new Error('The AI found no usable moments in the speech of this video.');
  log(`The AI found ${candidates.length} possible moments in ${round} round${round === 1 ? '' : 's'}.`);

  // Choose the best `wanted` from the candidates.
  let chosen = candidates;
  if (candidates.length > wanted) {
    setPhase('choosing the best moments');
    const list = candidates.map((c, i) => `${i}: ${fmtTime(c.start)}-${fmtTime(c.end)} (score ${c.score}) ${c.reason}`).join('\n');
    const user = `Here are ${candidates.length} candidate moments from one video, numbered from 0.
Choose the ${wanted} best for short viral clips. Spread them across the whole video (do not take many from the same minute) and prefer strong, self-contained moments.
Return ONLY JSON: {"pick":[index, index, ...]} with exactly ${wanted} different indexes.

CANDIDATES:
${list}`;
    let picks = [];
    try {
      const out = parseJsonLoose(await llm(user, { maxTokens: 1200, log }));
      picks = [...new Set((Array.isArray(out?.pick) ? out.pick : []).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < candidates.length))];
    } catch (e) {
      log(`The final choosing step did not answer — taking the highest scored moments instead.`);
    }
    chosen = picks.map((i) => ({ ...candidates[i], rank: 0 }));
    if (chosen.length < wanted) {
      const used = new Set(picks);
      chosen.push(...candidates.map((c, i) => ({ ...c, rank: 1, index: i })).filter((c) => !used.has(c.index)));
    }
  }
  chosen = removeOverlaps(chosen, (a, b) => (a.rank || 0) - (b.rank || 0) || b.score - a.score).slice(0, wanted).map(({ rank, index, ...c }) => c).sort((a, b) => a.start - b.start);

  const failedParts = failed.size;
  const notice = shortfallNote(requested, chosen.length, limit, { minLen, quietParts, parts: windows.length, failedParts, quietMinutes: countQuietMinutes(segments, duration), minutes: Math.ceil(duration / 60) });
  return { clips: chosen, requested, made: chosen.length, notice, stats: { parts: windows.length, quietParts, failedParts, candidates: candidates.length, rounds: round } };
}
