import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, runCapture, tool, runningTools, stopRunningTools, fmtTime, nowLocal, sleep } from '../lib/tools.mjs';

test('a program that finishes well resolves and its output lines arrive in order', async () => {
  const lines = [];
  await run('/bin/sh', ['-c', 'echo one; echo two 1>&2'], (l) => lines.push(l));
  assert.deepEqual(lines, ['one', 'two']);
  assert.deepEqual(runningTools(), []);
});

test('a program that fails rejects with its error line — not with a progress line', async () => {
  await assert.rejects(
    () => run('/bin/sh', ['-c', 'echo 12.5% done; echo ERROR: something broke; echo last line; exit 1']),
    (e) => /sh failed: ERROR: something broke/.test(e.message),
  );
  await assert.rejects(() => run('/no/such/program-here', []), /Could not start/);
});

test('a crash inside the progress reading cannot break the job', async () => {
  await run('/bin/sh', ['-c', 'echo hello'], () => { throw new Error('bug in progress code'); });
});

test('programs the app started are stopped when the app closes', async () => {
  const waiting = run('/bin/sleep', ['30']);
  await sleep(200);
  assert.equal(runningTools().length, 1);
  stopRunningTools();
  assert.deepEqual(runningTools(), []);
  await assert.rejects(() => waiting, /sleep failed/);
});

test('collected output of a program', async () => {
  const ok = await runCapture('/bin/sh', ['-c', 'echo out; echo err 1>&2']);
  assert.deepEqual([ok.code, ok.out, ok.err], [0, 'out\n', 'err\n']);
  const bad = await runCapture('/bin/sh', ['-c', 'exit 3']);
  assert.equal(bad.code, 3);
  await assert.rejects(() => runCapture('/no/such/program-here', []), /Could not start/);
});

test('tools are found once and remembered', () => {
  assert.equal(typeof tool('ffmpeg'), 'string');
  assert.equal(tool('ffmpeg'), tool('ffmpeg'));
});
