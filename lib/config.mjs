// ClipFactory configuration: where things live and how API keys are stored.
import path from 'node:path';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// The app folder (code). Test runs can point every data path somewhere else.
export const APP_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// All jobs are saved here: one numbered folder per video (clips, upload pack, transcripts, downloads).
export const DATA_DIR = process.env.CLIPFACTORY_DATA_DIR || path.join(homedir(), 'clipfactory');
export const WORK_DIR = process.env.CLIPFACTORY_WORK_DIR || path.join(APP_ROOT, 'work');
export const CACHE_DIR = process.env.CLIPFACTORY_CACHE_DIR || path.join(APP_ROOT, '.cache');
export const MODELS_DIR = path.join(APP_ROOT, 'models');
export const ENV_FILE = process.env.CLIPFACTORY_ENV_FILE || path.join(APP_ROOT, '.env');
export const PORT = Number(process.env.CLIPFACTORY_PORT) || 4788;

let envCache = null;
export async function loadEnv() {
  if (envCache) return envCache;
  envCache = {};
  if (existsSync(ENV_FILE)) {
    for (const line of (await readFile(ENV_FILE, 'utf8')).split('\n')) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m) envCache[m[1]] = m[2].trim();
    }
  }
  return envCache;
}
export const hasGroqKey = async () => !!(await loadEnv()).GROQ_API_KEY;
export const hasZaiKey = async () => !!(await loadEnv()).ZAI_API_KEY;

// Save one key and keep every other line of the env file — saving a key must never wipe another.
export async function saveEnvValue(name, value) {
  if (!/^[A-Z0-9_]+$/.test(name)) throw new Error('Bad key name.');
  let lines = [];
  if (existsSync(ENV_FILE)) lines = (await readFile(ENV_FILE, 'utf8')).split('\n').filter((l) => l.trim() && !l.startsWith(`${name}=`));
  lines.push(`${name}=${value.trim()}`);
  await writeFile(ENV_FILE, lines.join('\n') + '\n', { mode: 0o600 });
  await chmod(ENV_FILE, 0o600);
  envCache = null;
}
