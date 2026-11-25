// Talking to the AI services. Z.AI (the owner's plan) first, Groq as fallback.
// Keys are read from the env file and never logged or returned.
import { loadEnv } from './config.mjs';
import { sleep } from './tools.mjs';

// Where the AI services live and how long to wait when they are busy. Tests point these at a
// stand-in server with tiny waits, so the patience logic can be tried without waiting minutes.
const GROQ_BASE = process.env.CLIPFACTORY_GROQ_BASE || 'https://api.groq.com/openai/v1';
const ZAI_BASE = process.env.CLIPFACTORY_ZAI_BASE || 'https://api.z.ai/api/paas/v4/chat/completions';
const WAIT_MS = Number(process.env.CLIPFACTORY_AI_WAIT_MS) || 30000;
export const ZAI_MODEL = process.env.CLIPFACTORY_LLM_MODEL || 'glm-4.6';
export const ZAI_VISION_MODEL = process.env.CLIPFACTORY_VISION_MODEL || 'glm-4.6v';
const GROQ_LLM_MODEL = 'openai/gpt-oss-120b';
export const DEFAULT_SYSTEM = 'You are an expert short-form video editor for YouTube Shorts and TikTok. You answer with ONLY valid JSON, no other text.';

export async function errText(res) {
  const t = await res.text().catch(() => '');
  try { return (JSON.parse(t)?.error?.message || t).slice(0, 200); } catch { return t.slice(0, 200); }
}

// One request with patience: busy services (429/413) and hiccups are waited out, not fatal.
export async function fetchPatient(url, init, { log = () => {}, waitMs = WAIT_MS, maxTries = 8 } = {}) {
  for (let i = 1; ; i++) {
    let res;
    try {
      res = await fetch(url, init);
    } catch (e) {
      if (i >= 3) throw new Error(`No reply from the AI service (${String(e.message).slice(0, 80)}).`);
      log(`Network hiccup — retrying in ${Math.round(waitMs / 1000)}s…`);
      await sleep(waitMs);
      continue;
    }
    if (res.status === 429 || res.status === 413) {
      if (i >= maxTries) throw new Error(`AI service limit reached (HTTP ${res.status}) after several waits.`);
      const ra = Number(res.headers.get('retry-after'));
      const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 120000) : waitMs;
      log(`AI service is busy (HTTP ${res.status}) — waiting ${Math.round(wait / 1000)}s, then continuing…`);
      await sleep(wait);
      continue;
    }
    if (res.status >= 500) {
      if (i >= 4) throw new Error(`AI server error (HTTP ${res.status}).`);
      const wait = (waitMs / 2) * i; // 15 s, 30 s, 45 s in real use
      log(`AI hiccup (HTTP ${res.status}) — retrying in ${Math.round(wait / 1000)}s…`);
      await sleep(wait);
      continue;
    }
    return res;
  }
}

async function chat(url, key, model, body, { log, timeoutMs, waitMs, maxTries }) {
  const res = await fetchPatient(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, ...body }),
    signal: AbortSignal.timeout(timeoutMs),
  }, { log, waitMs, maxTries });
  if (!res.ok) {
    const e = new Error(`AI failed (HTTP ${res.status}). ${await errText(res)}`);
    e.status = res.status;
    throw e;
  }
  const data = await res.json();
  const text = String(data?.choices?.[0]?.message?.content ?? '');
  if (!text.trim()) throw new Error('The AI sent an empty answer.');
  return text;
}

// Ask for a JSON answer (or plain text with json:false). Returns the answer as text.
// Z.AI (the owner's plan) first; if it cannot answer, the same question goes to Groq.
export async function askLLM(user, { system = DEFAULT_SYSTEM, maxTokens = 2000, json = true, log = () => {}, timeoutMs = 180000 } = {}) {
  const env = await loadEnv();
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  let firstError = null;
  if (env.ZAI_API_KEY) {
    try {
      return await chat(ZAI_BASE, env.ZAI_API_KEY, ZAI_MODEL, {
        temperature: 0.7, max_tokens: maxTokens, thinking: { type: 'disabled' }, messages,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      }, { log, timeoutMs, waitMs: WAIT_MS, maxTries: 6 });
    } catch (e) {
      firstError = e;
      log(`Z.AI could not answer (${String(e.message).slice(0, 100)}) — trying Groq for this step.`);
    }
  }
  if (env.GROQ_API_KEY) {
    return chat(`${GROQ_BASE}/chat/completions`, env.GROQ_API_KEY, GROQ_LLM_MODEL, {
      temperature: 0.7, max_tokens: maxTokens, messages,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
    }, { log, timeoutMs, waitMs: WAIT_MS * 2, maxTries: 6 });
  }
  throw firstError || new Error('No AI key saved — a Z.AI or Groq key is needed.');
}

// "Look" at video frames (base64 JPEG) and say what is shown. Returns null when it cannot
// (no Z.AI key, nothing to see, the service does not answer, or the picture is unclear).
export const VISION_PROMPT = 'These frames come from one short video clip, in order. In at most 30 words, describe concretely what is shown: the game or place, who is in it, what they are doing, and anything notable (vehicles, weapons, animals, explosions, text on screen). If it is not clear, answer only: unclear. Do not guess names you cannot verify.';
export async function describeFrames(images, { log = () => {} } = {}) {
  const env = await loadEnv();
  if (!env.ZAI_API_KEY || !images?.some((b) => b)) return null;
  const content = [
    ...images.filter(Boolean).map((b64) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } })),
    { type: 'text', text: VISION_PROMPT },
  ];
  try {
    const text = await chat(ZAI_BASE, env.ZAI_API_KEY, ZAI_VISION_MODEL, { max_tokens: 500, temperature: 0.2, messages: [{ role: 'user', content }] },
      { log, timeoutMs: 120000, waitMs: WAIT_MS, maxTries: 4 });
    const t = text.trim();
    return /^unclear/i.test(t) ? null : t.slice(0, 300);
  } catch (e) {
    log(`Picture look-up did not work (${String(e.message).slice(0, 80)}) — titles will use the transcript only.`);
    return null;
  }
}

// The AI's JSON, even when wrapped in ``` fences or extra text.
export function parseJsonLoose(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(t); } catch { /* fall through */ }
  const first = t.indexOf('{');
  const last = t.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try { return JSON.parse(t.slice(first, last + 1)); } catch { /* fall through */ }
  }
  throw new Error('The AI returned unreadable output.');
}
