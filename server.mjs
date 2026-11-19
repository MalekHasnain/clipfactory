#!/usr/bin/env node
// ClipFactory — your own clip maker (YouTube + local files). Zero npm dependencies (Node 20+).
// Start: node server.mjs  →  http://localhost:4788
import http from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { startJob, currentJob, hasKey, saveKey, EXPORTS_DIR } from './lib/pipeline.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = 4788;
const VIDEO_RE = /\.(mp4|mov|mkv|flv|ts|m4v|webm|avi)$/i;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (d) => { data += d; if (data.length > 20000) reject(new Error('Request too large')); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
    req.on('error', reject);
  });
}

// Scan common folders for video files (OBS recordings, downloads) for the Local-file picker
async function listLocalVideos() {
  const home = homedir();
  const folders = [path.join(home, 'Movies'), path.join(home, 'Movies', 'OBS'), path.join(home, 'Downloads'), path.join(home, 'Desktop'), path.join(home, 'Videos')];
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
        if (st.isFile() && st.size > 1024 * 1024) found.push({ path: full, name, sizeMB: Math.round(st.size / 1048576), modified: st.mtime.toISOString().slice(0, 16).replace('T', ' ') });
      } catch { /* unreadable entry — skip */ }
    }
  }
  found.sort((a, b) => b.modified.localeCompare(a.modified));
  return found.slice(0, 40);
}

const server = http.createServer(async (req, res) => {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  try {
    if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(await readFile(path.join(ROOT, 'public', 'index.html')));
    } else if (req.method === 'GET' && req.url === '/api/job') {
      json(200, { hasKey: await hasKey(), job: currentJob() });
    } else if (req.method === 'GET' && req.url === '/api/localfiles') {
      json(200, { ok: true, files: await listLocalVideos() });
    } else if (req.method === 'POST' && req.url === '/api/key') {
      const body = await readBody(req);
      const key = (body.key || '').trim();
      if (!/^gsk_[A-Za-z0-9]{20,}$/.test(key)) return json(400, { ok: false, error: 'That does not look like a Groq key. Groq keys start with gsk_ — copy it again from console.groq.com/keys.' });
      await saveKey(key);
      json(200, { ok: true });
    } else if (req.method === 'POST' && req.url === '/api/job') {
      const body = await readBody(req);
      const job = await startJob(body);
      json(200, { ok: true, job });
    } else if (req.method === 'POST' && req.url === '/api/open') {
      if (process.platform === 'win32') spawn('explorer', [EXPORTS_DIR]);
      else spawn('open', [EXPORTS_DIR]);
      json(200, { ok: true });
    } else {
      json(404, { error: 'Not found' });
    }
  } catch (e) {
    json(400, { ok: false, error: e.message });
  }
});

server.listen(PORT, () => console.log(`ClipFactory ready -> http://localhost:${PORT}`));
