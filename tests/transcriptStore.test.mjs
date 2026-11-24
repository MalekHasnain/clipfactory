import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, utimes, stat, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Rule for this test: NO app file is imported on top. App files read their settings the moment
// they load, so every path is redirected to a private place first, then the files are loaded,
// and it is PROVEN that they point at the private place before anything is called.
const dir = await mkdtemp(path.join(tmpdir(), 'cf-cache-test-'));
const cacheDir = path.join(dir, 'cache');
process.env.CLIPFACTORY_CACHE_DIR = cacheDir;
const store = await import('../lib/transcriptStore.mjs');
const { readJson } = await import('../lib/storage.mjs');
const { CACHE_DIR } = await import('../lib/config.mjs');
after(() => rm(dir, { recursive: true, force: true }));

const privatePaths = () => {
  assert.equal(CACHE_DIR, cacheDir, 'cache must be the private test folder');
  assert.ok(cacheDir.startsWith(tmpdir()));
};
const yt = { source: 'youtube', url: 'https://youtu.be/abc123', videoId: 'abc123', title: 'Test' };
const segs = [{ start: 0, end: 4, text: 'One two three.' }, { start: 10, end: 12, text: 'Four five six.' }];

test('a transcript is saved under the YouTube video id, whatever link form was used', async () => {
  privatePaths();
  assert.equal(await store.transcriptKey(yt), 'yt:abc123');
  assert.equal(await store.transcriptKey({ ...yt, url: 'https://www.youtube.com/watch?v=abc123' }), 'yt:abc123');
  assert.equal(await store.transcriptKey({ ...yt, videoId: null }), 'url:https://youtu.be/abc123');
});

test('a local file gets a new key when its size or change time changes', async () => {
  privatePaths();
  const file = path.join(dir, 'recording.mp4');
  await writeFile(file, 'abc');
  const local = { source: 'local', url: file };
  const first = await store.transcriptKey(local);
  assert.equal(first, `file:${file}|3|${Math.round((await stat(file)).mtimeMs)}`);
  await utimes(file, new Date(2030, 0, 1), new Date(2030, 0, 1));
  assert.notEqual(await store.transcriptKey(local), first); // the file changed: transcribe again
  await writeFile(file, 'abcdefg');
  assert.notEqual(await store.transcriptKey(local), first);
});

test('nothing is saved for an unknown video', async () => {
  privatePaths();
  assert.equal(await store.loadCached('yt:nothing', 100), null);
});

test('an empty transcript is a failure: it is never saved, so it is tried again next time', async () => {
  privatePaths();
  const key = await store.transcriptKey(yt);
  await store.saveCached(key, yt, [], 'whisper-local', 'en');
  assert.equal(await store.loadCached(key, 300), null);
  await assert.rejects(() => readdir(cacheDir), /ENOENT/); // not even the folder was created
});

test('a saved transcript is read back and cleaned against the real video length', async () => {
  privatePaths();
  const key = await store.transcriptKey(yt);
  await store.saveCached(key, yt, segs, 'whisper-local', 'en');
  assert.deepEqual(await store.loadCached(key, 300), segs);
  assert.deepEqual(await store.loadCached(key, 11), [segs[0], { start: 10, end: 11, text: 'Four five six.' }]);
  const file = path.join(cacheDir, (await readdir(cacheDir))[0]);
  const saved = await readJson(file);
  assert.deepEqual([saved.engine, saved.language, saved.source], ['whisper-local', 'en', yt.url]);
});

test('asking for another language than the saved transcript was made in transcribes again', async () => {
  privatePaths();
  const key = await store.transcriptKey(yt);
  assert.equal(await store.loadCached(key, 300, 'ur'), null); // saved in English, Urdu asked for
  assert.deepEqual(await store.loadCached(key, 300, 'en'), segs);
  assert.deepEqual(await store.loadCached(key, 300), segs); // "detect automatically" accepts it
  await store.saveCached(key, yt, segs, 'whisper-local', 'ur');
  assert.equal(await store.loadCached(key, 300, 'en'), null);
  assert.deepEqual(await store.loadCached(key, 300, 'ur'), segs);
});

test('an old-style save without the engine mark, or a damaged file, is not trusted', async () => {
  privatePaths();
  const key = await store.transcriptKey(yt);
  const file = path.join(cacheDir, (await readdir(cacheDir))[0]);
  await writeFile(file, JSON.stringify({ source: yt.url, segments: segs }));
  assert.equal(await store.loadCached(key, 300), null);
  await writeFile(file, '{broken');
  assert.equal(await store.loadCached(key, 300), null);
});
