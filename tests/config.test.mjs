import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The config reads its paths when it is loaded, so point it at a private place first.
const dir = await mkdtemp(path.join(tmpdir(), 'cf-config-test-'));
const envFile = path.join(dir, 'test.env');
process.env.CLIPFACTORY_ENV_FILE = envFile;
process.env.CLIPFACTORY_DATA_DIR = path.join(dir, 'jobs');
process.env.CLIPFACTORY_PORT = '4788';
const config = await import('../lib/config.mjs');
after(() => rm(dir, { recursive: true, force: true }));

test('settings can be redirected for tests without touching the real app files', () => {
  assert.equal(config.ENV_FILE, envFile);
  assert.equal(config.DATA_DIR, path.join(dir, 'jobs'));
  assert.equal(config.PORT, 4788);
  assert.equal(config.MODELS_DIR, path.join(config.APP_ROOT, 'models'));
});

test('keys are read from the env file; nothing is saved when the file is missing', async () => {
  assert.equal(await config.hasZaiKey(), false);
  assert.equal(await config.hasGroqKey(), false);
});

test('saving one key keeps the other keys that are already there', async () => {
  await writeFile(envFile, 'ZAI_API_KEY=dummy-zai\nSOMETHING_ELSE=kept\n');
  await config.saveEnvValue('GROQ_API_KEY', 'gsk_dummy_groq');
  let text = await readFile(envFile, 'utf8');
  assert.match(text, /^ZAI_API_KEY=dummy-zai$/m);
  assert.match(text, /^SOMETHING_ELSE=kept$/m);
  assert.match(text, /^GROQ_API_KEY=gsk_dummy_groq$/m);
  assert.equal((await stat(envFile)).mode & 0o777, 0o600); // readable by the owner only
  assert.equal(await config.hasZaiKey(), true);
  assert.equal(await config.hasGroqKey(), true);

  await config.saveEnvValue('GROQ_API_KEY', 'gsk_replaced'); // saving again replaces the old value
  text = await readFile(envFile, 'utf8');
  assert.doesNotMatch(text, /gsk_dummy_groq/);
  assert.match(text, /^GROQ_API_KEY=gsk_replaced$/m);
  assert.match(text, /^ZAI_API_KEY=dummy-zai$/m);
});

test('only proper key names are accepted', async () => {
  await assert.rejects(() => config.saveEnvValue('bad name', 'x'), /Bad key name/);
  await assert.rejects(() => config.saveEnvValue('A=B', 'x'), /Bad key name/);
});
