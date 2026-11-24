#!/usr/bin/env node
// ClipFactory — your own clip maker (YouTube + local files). Zero npm dependencies (Node 20+).
// Start: node server.mjs  →  http://localhost:4788
import http from 'node:http';
import { readFile, readdir, stat, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { APP_ROOT, DATA_DIR, PORT, hasGroqKey, hasZaiKey, saveEnvValue } from './lib/config.mjs';
import { currentJob, startJob } from './lib/jobRunner.mjs';
import { recoverAfterRestart } from './lib/jobEnd.mjs';
import { listJobs } from './lib/storage.mjs';
import { localWhisper } from './lib/transcribe.mjs';
import { nowLocal, stopToolsWhenAppCloses } from './lib/tools.mjs';

stopToolsWhenAppCloses(); // a download or cut never keeps running after the app is closed

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const VIDEO_RE = /\.(mp4|mov|mkv|flv|ts|m4v|webm|avi)$/i;
const GROQ_KEY_RE = /^gsk_[A-Za-z0-9]{20,}$/;
const ZAI_KEY_RE = /^[a-f0-9]{32}\.[A-Za-z0-9]{16}$/;
// This app is for the owner's own Mac only: it answers this address and this page, nothing else.
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (d) => { data += d; if (data.length > 20000) reject(new Error('Request too large.')); });
    req.on('end', () => { try { const o = JSON.parse(data || '{}'); if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error(); resolve(o); } catch { reject(new Error('Bad request body.')); } });
    req.on('error', reject);
  });
}

// Videos on this computer for the Local-file picker (OBS recordings, downloads).
async function listLocalVideos() {
  const home = homedir();
  const folders = [path.join(home, 'Movies'), path.join(home, 'Movies', 'OBS'), path.join(home, 'Videos'), path.join(home, 'Downloads'), path.join(home, 'Desktop')];
  const found = [];
  for (const folder of folders) {
    if (!existsSync(folder)) continue;
    let entries = [];
    try { entries = await readdir(folder); } catch { continue; }
    for (const name of entries) {
      if (!VIDEO_RE.test(name)) continue;
      const full = path.join(folder, name);
      try {
        const st = await stat(full);
        if (st.isFile() && st.size > 1024 * 1024) found.push({ path: full, name, folder: path.basename(folder), sizeMB: Math.round(st.size / 1048576), modified: nowLocal(st.mtime).slice(0, 16) });
      } catch { /* unreadable entry — skip */ }
    }
  }
  return found.sort((a, b) => b.modified.localeCompare(a.modified)).slice(0, 40);
}

// Opens a folder for the owner. Tests set CLIPFACTORY_NO_OPEN so nothing pops up on screen.
const openFolder = (dir) => {
  if (process.env.CLIPFACTORY_NO_OPEN) return;
  spawn(process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open', [dir], { detached: true, stdio: 'ignore' }).unref();
};

const server = http.createServer(async (req, res) => {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  try {
    // Only this computer, this page: blocks other devices and other websites from using the app.
    const host = String(req.headers.host || '').toLowerCase();
    if (!HOSTS.has(host)) return json(403, { ok: false, error: 'This app answers only on this computer (localhost).' });
    const origin = String(req.headers.origin || '').toLowerCase();
    if (origin && !ORIGINS.has(origin)) return json(403, { ok: false, error: 'Requests from other websites are blocked.' });
    const isPost = req.method === 'POST';
    if (isPost && !String(req.headers['content-type'] || '').startsWith('application/json')) return json(415, { ok: false, error: 'Expected a JSON request.' });
    const url = req.url.split('?')[0];

    if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(await readFile(path.join(ROOT, 'public', 'index.html')));
    } else if (req.method === 'GET' && url === '/api/state') {
      const [zai, groq] = [await hasZaiKey(), await hasGroqKey()];
      json(200, { ok: true, hasKey: zai || groq, hasZai: zai, hasGroq: groq, whisper: !!localWhisper(), dataDir: DATA_DIR, job: currentJob() });
    } else if (req.method === 'GET' && url === '/api/jobs') {
      json(200, { ok: true, jobs: await listJobs() });
    } else if (req.method === 'GET' && url === '/api/localfiles') {
      json(200, { ok: true, files: await listLocalVideos() });
    } else if (isPost && url === '/api/key') {
      const key = String((await readBody(req)).key || '').trim();
      if (GROQ_KEY_RE.test(key)) await saveEnvValue('GROQ_API_KEY', key);
      else if (ZAI_KEY_RE.test(key)) await saveEnvValue('ZAI_API_KEY', key);
      else return json(400, { ok: false, error: 'That does not look like an AI key. Groq keys start with gsk_ ; Z.AI keys look like 32 characters, a dot, then 16 characters.' });
      json(200, { ok: true });
    } else if (isPost && url === '/api/job') {
      json(200, { ok: true, job: await startJob(await readBody(req)) });
    } else if (isPost && url === '/api/open') {
      // Opens only the ClipFactory folder or one of the job folders found inside it — never any other path.
      const { number } = await readBody(req);
      let target = DATA_DIR;
      if (number !== undefined) {
        const n = Number(number);
        if (!Number.isInteger(n) || n < 1) return json(400, { ok: false, error: 'Bad job number.' });
        const job = (await listJobs()).find((j) => j.number === n);
        if (!job) return json(404, { ok: false, error: 'That job folder no longer exists.' });
        target = job.path;
      }
      await mkdir(target, { recursive: true });
      openFolder(target);
      json(200, { ok: true, opened: target });
    } else {
      json(404, { ok: false, error: 'Not found.' });
    }
  } catch (e) {
    json(400, { ok: false, error: String(e?.message || e) });
  }
});

server.on('error', (e) => {
  // A second copy of the app cannot take the port, so it stops here — before it could touch
  // the running job of the first copy.
  console.error(e.code === 'EADDRINUSE' ? `ClipFactory is already running — open http://localhost:${PORT}` : `ClipFactory could not start: ${e.message}`);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', async () => {
  // Only the copy of the app that owns the port comes here: it marks a job that was interrupted
  // by closing the app and clears small temp leftovers.
  await recoverAfterRestart();
  console.log(`ClipFactory ready -> http://localhost:${PORT}   (jobs folder: ${DATA_DIR})`);
});
