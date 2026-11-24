// Running outside tools (yt-dlp, ffmpeg, whisper) and small shared helpers.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { APP_ROOT } from './config.mjs';

function resolveTool(name) {
  if (process.platform === 'win32') {
    const local = path.join(APP_ROOT, 'bin', `${name}.exe`);
    if (existsSync(local)) return local;
    return name;
  }
  const r = spawnSync('zsh', ['-lc', `command -v ${name}`], { encoding: 'utf8' });
  return (r.stdout || '').trim() || name;
}
const tools = {};
export function tool(name) {
  if (!(name in tools)) tools[name] = resolveTool(name);
  return tools[name];
}

// Every outside program that is running right now (downloads, cutting, transcription).
const active = new Set();
export const runningTools = () => [...active];

// Run a command: resolve on exit code 0, reject with its most useful error line otherwise.
// Every output line is passed to onLine (used for progress), and a bug in that
// progress parsing can never break the job itself.
export function run(cmd, args, onLine) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    active.add(p);
    let lastLine = '';
    let lastErr = '';
    const feed = (d) => {
      for (const line of d.toString().split(/[\r\n]+/)) {
        if (!line) continue;
        lastLine = line;
        if (/error/i.test(line)) lastErr = line;
        try { onLine?.(line); } catch { /* progress parsing is best effort */ }
      }
    };
    p.stdout.on('data', feed);
    p.stderr.on('data', feed);
    p.on('error', (e) => { active.delete(p); reject(new Error(`Could not start ${path.basename(cmd)} (${e.message}).`)); });
    p.on('close', (code) => { active.delete(p); code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} failed: ${(lastErr || lastLine).slice(0, 300)}`)); });
  });
}

// Stop every outside program this app started (used when the app itself is closed while a job runs).
export function stopRunningTools() {
  for (const p of active) { try { p.kill('SIGTERM'); } catch { /* already gone */ } }
  active.clear();
}

// When the app is closed (Ctrl+C, the Terminal window, a normal stop), the programs it started
// must stop with it — otherwise a download keeps running unseen in the background.
export function stopToolsWhenAppCloses() {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => { stopRunningTools(); process.exit(signal === 'SIGINT' ? 130 : 143); });
  }
  process.on('exit', stopRunningTools);
}

// Run a command and collect its output (never throws; check `code`).
export function runCapture(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => reject(new Error(`Could not start ${path.basename(cmd)} (${e.message}).`)));
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

// 83 -> "01:23", 3725 -> "1:02:05"
export const fmtTime = (s) => {
  const t = Math.max(0, Math.round(Number(s) || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const mm = `${String(m).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  return h ? `${h}:${mm}` : mm;
};

// Local time, e.g. "2026-11-25 02:50:07" (the owner reads times in his own time zone).
export function nowLocal(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
