#!/usr/bin/env node
// ClipFactory — your own YouTube clip maker. Zero npm dependencies (Node 20+).
// Start: node server.mjs  →  http://localhost:4788
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { startJob, currentJob, hasKey, saveKey, EXPORTS_DIR } from './lib/pipeline.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = 4788;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (d) => { data += d; if (data.length > 20000) reject(new Error('Request too large')); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  try {
    if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(await readFile(path.join(ROOT, 'public', 'index.html')));
    } else if (req.method === 'GET' && req.url === '/api/job') {
      json(200, { hasKey: await hasKey(), job: currentJob() });
    } else if (req.method === 'POST' && req.url === '/api/key') {
      const body = await readBody(req);
      const key = (body.key || '').trim();
      if (!/^gsk_[A-Za-z0-9]{20,}$/.test(key)) return json(400, { ok: false, error: 'That does not look like a Groq key. Groq keys start with gsk_ — copy it again from console.groq.com/keys.' });
      await saveKey(key);
      json(200, { ok: true });
    } else if (req.method === 'POST' && req.url === '/api/job') {
      const body = await readBody(req);
      const job = await startJob(body.url || '', body);
      json(200, { ok: true, job });
    } else if (req.method === 'POST' && req.url === '/api/open') {
      spawn('open', [EXPORTS_DIR]);
      json(200, { ok: true });
    } else {
      json(404, { error: 'Not found' });
    }
  } catch (e) {
    json(400, { ok: false, error: e.message });
  }
});

server.listen(PORT, () => console.log(`ClipFactory ready -> http://localhost:${PORT}`));
