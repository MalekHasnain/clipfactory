// The AI step — tried against a stand-in AI service on this computer, so the patience and
// fallback logic can be tested in seconds without the real services, the real keys or the network.
//
// Rule for this test: NO app file is imported on top. App files read their settings the moment
// they load, so everything is redirected to private places FIRST.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ZAI_KEY = 'dummy-zai-key-0001';
const GROQ_KEY = 'gsk_dummy-groq-key-0002';

// The stand-in: answers each request with the next planned step for that service.
const standIn = { zai: [], groq: [], seen: [] };
const answer = (content) => ({ status: 200, body: { choices: [{ message: { content } }] } });
const plain = (status) => ({ status, body: { error: { message: `stand-in says ${status}` } } });
let server;
let dir;
const privatePaths = async () => {
  const config = await import('../lib/config.mjs');
  assert.equal(config.ENV_FILE, path.join(dir, 'keys.env'), 'keys must come from the private test file');
};
const llm = async () => (await import('../lib/llm.mjs'));

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'cf-llm-test-'));
  await writeFile(path.join(dir, 'keys.env'), `ZAI_API_KEY=${ZAI_KEY}\nGROQ_API_KEY=${GROQ_KEY}\n`);
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const service = req.url.startsWith('/zai') ? 'zai' : 'groq';
      let parsed = {};
      try { parsed = JSON.parse(body); } catch { /* no body */ }
      standIn.seen.push({ service, auth: req.headers.authorization, body: parsed });
      const step = standIn[service].shift() || answer('{"fallback":true}');
      res.writeHead(step.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(step.body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.CLIPFACTORY_ENV_FILE = path.join(dir, 'keys.env');
  process.env.CLIPFACTORY_ZAI_BASE = `${base}/zai/chat/completions`;
  process.env.CLIPFACTORY_GROQ_BASE = `${base}/groq`;
  process.env.CLIPFACTORY_AI_WAIT_MS = '20';
});
after(async () => { if (server) server.close(); if (dir) await rm(dir, { recursive: true, force: true }); });
const reset = () => { standIn.zai = []; standIn.groq = []; standIn.seen = []; };

test('Z.AI answers; the key is sent to the service only and never appears in the log', async () => {
  await privatePaths();
  const { askLLM } = await llm();
  reset();
  standIn.zai.push(answer('{"clips":[]}'));
  const logs = [];
  const text = await askLLM('Find moments', { log: (m) => logs.push(m), maxTokens: 777 });
  assert.equal(text, '{"clips":[]}');
  assert.equal(standIn.seen.length, 1);
  const sent = standIn.seen[0];
  assert.equal(sent.service, 'zai');
  assert.equal(sent.auth, `Bearer ${ZAI_KEY}`);
  assert.equal(sent.body.model, 'glm-4.6');
  assert.equal(sent.body.max_tokens, 777);
  assert.deepEqual(sent.body.thinking, { type: 'disabled' });
  assert.deepEqual(sent.body.response_format, { type: 'json_object' });
  assert.equal(sent.body.messages[1].content, 'Find moments');
  assert.ok(!logs.some((l) => l.includes(ZAI_KEY) || l.includes(GROQ_KEY)));
});

test('a busy service is waited out: two "busy" answers, then success', async () => {
  await privatePaths();
  const { askLLM } = await llm();
  reset();
  standIn.zai.push(plain(429), plain(413), answer('{"ok":true}'));
  const logs = [];
  assert.equal(await askLLM('hello', { log: (m) => logs.push(m) }), '{"ok":true}');
  assert.equal(standIn.seen.length, 3);
  assert.equal(logs.filter((l) => /busy/.test(l)).length, 2);
});

test('a server hiccup is retried and then succeeds', async () => {
  await privatePaths();
  const { askLLM } = await llm();
  reset();
  standIn.zai.push(plain(503), plain(500), answer('{"ok":true}'));
  const logs = [];
  assert.equal(await askLLM('hello', { log: (m) => logs.push(m) }), '{"ok":true}');
  assert.equal(standIn.seen.length, 3);
  assert.equal(logs.filter((l) => /hiccup \(HTTP 50\d\)/.test(l)).length, 2);
});

test('a service that stays busy gives up after its tries with a clear message', async () => {
  await privatePaths();
  const { fetchPatient } = await llm();
  reset();
  standIn.zai.push(plain(429), plain(429), plain(429));
  await assert.rejects(() => fetchPatient(process.env.CLIPFACTORY_ZAI_BASE, { method: 'POST', body: '{}' }, { maxTries: 3, waitMs: 5 }), /limit reached \(HTTP 429\)/);
  assert.equal(standIn.seen.length, 3);
  standIn.zai.push(plain(500), plain(500), plain(500), plain(500));
  await assert.rejects(() => fetchPatient(process.env.CLIPFACTORY_ZAI_BASE, { method: 'POST', body: '{}' }, { waitMs: 5 }), /AI server error \(HTTP 500\)/);
  assert.equal(standIn.seen.length, 7);
  standIn.zai.push(plain(500), plain(500), answer('{"ok":true}'));
  const res = await fetchPatient(process.env.CLIPFACTORY_ZAI_BASE, { method: 'POST', body: '{}' }, { waitMs: 5 });
  assert.equal(res.status, 200);
});

test('when Z.AI refuses, the same question goes to Groq', async () => {
  await privatePaths();
  const { askLLM } = await llm();
  reset();
  standIn.zai.push(plain(400), answer('')); // a refusal, then (for the next call) an empty answer
  standIn.groq.push(answer('{"from":"groq"}'), answer('{"from":"groq-2"}'));
  const logs = [];
  assert.equal(await askLLM('question one', { log: (m) => logs.push(m) }), '{"from":"groq"}');
  assert.equal(await askLLM('question two', { log: (m) => logs.push(m) }), '{"from":"groq-2"}');
  assert.equal(standIn.seen.filter((s) => s.service === 'groq').length, 2);
  assert.equal(standIn.seen.find((s) => s.service === 'groq').auth, `Bearer ${GROQ_KEY}`);
  assert.equal(standIn.seen.find((s) => s.service === 'groq').body.model, 'openai/gpt-oss-120b');
  assert.equal(standIn.seen.find((s) => s.service === 'groq').body.messages[1].content, 'question one');
  assert.equal(logs.filter((l) => /trying Groq/.test(l)).length, 2);
  assert.ok(!logs.some((l) => l.includes(ZAI_KEY) || l.includes(GROQ_KEY)));
});

test('Z.AI failing all its tries → Groq; when Groq stays busy too → a clear error with no key in it', async () => {
  await privatePaths();
  const { askLLM } = await llm();
  reset();
  standIn.zai.push(plain(500), plain(500), plain(500), plain(500)); // gives up after four tries → Groq
  standIn.groq.push(plain(429), plain(429), plain(429), plain(429), plain(429), plain(429)); // stays busy → error
  const logs = [];
  await assert.rejects(() => askLLM('hard question', { log: (m) => logs.push(m), timeoutMs: 5000 }), /limit reached \(HTTP 429\)/);
  assert.equal(standIn.seen.filter((s) => s.service === 'zai').length, 4);
  assert.equal(standIn.seen.filter((s) => s.service === 'groq').length, 6);
  assert.ok(!logs.some((l) => l.includes(ZAI_KEY) || l.includes(GROQ_KEY)));
});

test('a service that cannot be reached on the network is tried three times, then reported', async () => {
  await privatePaths();
  const { fetchPatient } = await llm();
  const logs = [];
  await assert.rejects(
    () => fetchPatient('http://127.0.0.1:9/nowhere', { method: 'POST', body: '{}' }, { log: (m) => logs.push(m), waitMs: 5 }),
    /No reply from the AI service/,
  );
  assert.equal(logs.filter((l) => /Network hiccup/.test(l)).length, 2);
});

test('no key saved → a clear message instead of a request (checked in a separate program, as the app really runs)', async () => {
  // the app files read the key file when they load, so this is tried in a fresh program with an empty key file
  const noKeys = path.join(dir, 'nokeys.env');
  await writeFile(noKeys, 'SOMETHING=else\n');
  const script = [
    `import { askLLM, describeFrames } from ${JSON.stringify(new URL('../lib/llm.mjs', import.meta.url).href)};`,
    "try { await askLLM('hello'); console.log('RESULT: no error'); } catch (e) { console.log('ERROR: ' + e.message); }",
    "console.log('PICTURE: ' + (await describeFrames(['QUJD'])));",
  ].join('\n');
  const { execFileSync } = await import('node:child_process');
  reset();
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { ...process.env, CLIPFACTORY_ENV_FILE: noKeys },
  });
  assert.match(out, /ERROR: No AI key saved/);
  assert.match(out, /PICTURE: null/);
  assert.equal(standIn.seen.length, 0); // nothing was sent anywhere
});

test('an empty answer is an error for that service', async () => {
  await privatePaths();
  const { askLLM } = await llm();
  reset();
  standIn.zai.push(answer('   '), answer('   '));
  standIn.groq.push(answer('{"from":"groq"}'), plain(400));
  const logs = [];
  assert.equal(await askLLM('one', { log: (m) => logs.push(m) }), '{"from":"groq"}');
  await assert.rejects(() => askLLM('two', { log: (m) => logs.push(m) }), /HTTP 400.*stand-in says 400/);
  assert.ok(logs.some((l) => /Z.AI could not answer \(The AI sent an empty answer\./.test(l)));
});

test('pictures: a description comes back; "unclear" or a failure gives null', async () => {
  await privatePaths();
  const { describeFrames } = await llm();
  reset();
  standIn.zai.push(answer('A red car speeds down a city highway at night.'));
  assert.equal(await describeFrames(['QUJD', 'REVG']), 'A red car speeds down a city highway at night.');
  const sent = standIn.seen[0];
  assert.equal(sent.body.model, 'glm-4.6v');
  assert.equal(sent.body.messages[0].content.filter((c) => c.type === 'image_url').length, 2);
  assert.equal(sent.body.messages[0].content[0].image_url.url, 'data:image/jpeg;base64,QUJD');
  assert.match(sent.body.messages[0].content.at(-1).text, /In at most 30 words/);

  standIn.zai.push(answer('  Unclear.  '));
  assert.equal(await describeFrames(['QUJD']), null);
  standIn.zai.push(plain(500), plain(500), plain(500), plain(500));
  const logs = [];
  assert.equal(await describeFrames(['QUJD'], { log: (m) => logs.push(m) }), null);
  assert.ok(logs.some((l) => /Picture look-up did not work/));
  reset();
  assert.equal(await describeFrames([]), null);
  assert.equal(await describeFrames([null]), null);
  assert.equal(standIn.seen.length, 0); // nothing to see → no request at all
});

test("the AI's JSON is read even when wrapped in fences or extra text", async () => {
  await privatePaths();
  const { parseJsonLoose } = await llm();
  assert.deepEqual(parseJsonLoose('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('Here you go: {"a":1} hope it helps'), { a: 1 });
  assert.throws(() => parseJsonLoose('no json here'), /unreadable/);
  assert.throws(() => parseJsonLoose(''), /unreadable/);
});
