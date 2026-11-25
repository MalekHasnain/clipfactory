// ONE WHOLE JOB, start to finish, on EVERY test run — with no network and no Whisper: a
// stand-in AI and a stand-in speech-to-text take the place of the real ones. Everything else is
// the real code: the job runner, the job folder, cutting with ffmpeg, the text packs, the record,
// and what happens at the end of a job.
//
// Rule for this test: NO app file is imported on top. App files read their settings the moment
// they load, so everything is redirected to private places FIRST, and that is checked.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeTestVideo, makeSegments, fakeMomentLlm } from './helpers.mjs';

let dir;
let dataDir;
let workDir;
let app; // the app's own modules, loaded only after everything points at private places
let video; // a real little video, wide, with sound

// The stand-in speech-to-text: a fixed transcript (never empty unless a test asks for that).
const makeStandInTranscribe = () => {
  const calls = [];
  const transcribe = async () => { calls.push(true); return { segments: makeSegments(40, 5), language: 'en' }; };
  return { calls, transcribe };
};
// The stand-in AI answers the three questions a job asks: where are the moments, what is the
// keyword, and which titles — each read from the question itself.
const makeStandInLlm = () => {
  const asked = [];
  const moments = fakeMomentLlm();
  const llm = async (user, opts) => {
    asked.push(user);
    if (/Find the main search keyword/.test(user)) return JSON.stringify({ main: 'GTA 6', focus: ['GTA 6 secret mission', 'Vice City'] });
    if (/^For every clip below/m.test(user)) {
      const numbers = [...user.matchAll(/^(\d+)\. \[/gm)].map((m) => Number(m[1]));
      return JSON.stringify({ clips: numbers.map((n) => ({ title: `GTA 6: Scene ${n} From The Mission`, alt_titles: [`GTA 6: Other Angle ${n}`], description: `Scene ${n} shows the characters arguing about the plan and leaving the city. #GTA6`, tags: ['gta 6', 'vice city'] })) });
    }
    return moments.llm(user, opts);
  };
  return { llm, asked, momentCalls: moments.calls };
};
// The job is finished when its status is no longer "running" AND the clean-up at the end of a
// job has run too (it removes the job's temp folder).
const waitFor = async (job, seconds = 120) => {
  const t0 = Date.now();
  const cleaned = () => !job.id || !existsSync(path.join(workDir, job.id));
  while (job.status === 'running' || !cleaned()) {
    if (Date.now() - t0 > seconds * 1000) throw new Error(`the job is still running after ${seconds}s: ${job.phase}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  return job;
};
const names = async (...subs) => (await readdir(path.join(...subs))).sort();
const text = (...subs) => readFile(path.join(...subs), 'utf8');

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'cf-job-test-'));
  dataDir = path.join(dir, 'jobs');
  workDir = path.join(dir, 'work');
  // private places and private keys — set before any app file is loaded
  process.env.CLIPFACTORY_DATA_DIR = dataDir;
  process.env.CLIPFACTORY_WORK_DIR = workDir;
  process.env.CLIPFACTORY_CACHE_DIR = path.join(dir, 'cache');
  process.env.CLIPFACTORY_ENV_FILE = path.join(dir, 'keys.env');
  await writeFile(path.join(dir, 'keys.env'), 'ZAI_API_KEY=dummy-zai-key-for-the-job-test\nGROQ_API_KEY=dummy-groq-key-for-the-job-test\n');
  // safety net: should any step ever reach the real AI services, it is sent to a closed local port instead
  process.env.CLIPFACTORY_ZAI_BASE = 'http://127.0.0.1:9/chat/completions';
  process.env.CLIPFACTORY_GROQ_BASE = 'http://127.0.0.1:9';
  process.env.CLIPFACTORY_AI_WAIT_MS = '10';
  const config = await import('../lib/config.mjs');
  assert.equal(config.DATA_DIR, dataDir, 'jobs must go to the private test folder');
  assert.equal(config.WORK_DIR, workDir, 'temp files must go to the private test folder');
  assert.equal(config.CACHE_DIR, path.join(dir, 'cache'), 'the transcript cache must be the private one');
  assert.equal(config.ENV_FILE, path.join(dir, 'keys.env'), 'keys must come from the private test file');
  app = {
    jobRunner: await import('../lib/jobRunner.mjs'),
    jobSource: await import('../lib/jobSource.mjs'),
    makeClips: await import('../lib/makeClips.mjs').then((m) => m.makeClips),
    video: await import('../lib/video.mjs'),
    storage: await import('../lib/storage.mjs'),
  };
  video = await makeTestVideo(path.join(dir, 'my recording.mp4'), { seconds: 40, width: 1280, height: 720 });
});
after(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

test('a whole job with a local recording, offline: folder → transcript → moments → keyword → titles → clips → packs → record', async () => {
  const llm = makeStandInLlm();
  const stt = makeStandInTranscribe();
  const job = await waitFor(await app.jobRunner.startJob({ localPath: video, topic: 'GTA 6 secret mission', clipsWanted: 2, minLen: 5, maxLen: 15, vision: false }, { llm: llm.llm, transcribe: stt.transcribe }));
  assert.equal(job.status, 'done', job.error);
  assert.equal(job.clips.length, 2);
  assert.deepEqual([job.number, job.folderName, job.folder], [1, '001 - my recording', path.join(dataDir, '001 - my recording')]);
  assert.equal(job.clipsRequested, 2);
  assert.equal(job.notice, '');

  // the five sub-folders, and only those
  assert.deepEqual(await names(job.folder), ['clips', 'downloads', 'job info', 'transcripts', 'upload pack']);
  assert.deepEqual(await names(job.folder, 'downloads'), []); // a local file: nothing to save
  assert.deepEqual(await names(workDir), []); // a finished job leaves no temp files

  // the clips are real vertical videos with sound, each named exactly like its title
  const files = await names(job.folder, 'clips');
  assert.deepEqual(files, ['GTA 6 - Scene 1 From The Mission.mp4', 'GTA 6 - Scene 2 From The Mission.mp4']);
  for (const c of job.clips) {
    assert.equal(path.basename(c.file), `${c.title}.mp4`);
    assert.deepEqual([c.layout, c.untitled, c.fallback], ['blur', false, false]); // made in the default format without choosing one
    assert.ok(c.seconds >= 5 && c.seconds <= 16, `clip length ${c.seconds}s`);
    assert.deepEqual(c.altTitles, [`GTA 6: Other Angle ${job.clips.indexOf(c) + 1}`]); // hook titles: one per clip, never the same twice in a job
    assert.ok(c.description.length >= 20 && c.tags[0] === 'gta 6' && c.hashtags.length >= 1 && !c.hashtags.includes(''));
    assert.match(c.said, /Line \d+ of the story/);
    assert.equal(c.subtitles, ''); // this test video has no subtitles in its picture
    assert.ok(c.reason && c.start >= 0 && c.end <= 40);
    const made = await app.video.probeFile(path.join(job.folder, c.file));
    assert.deepEqual([made.width, made.height], [1080, 1920], 'a Short is a vertical 1080×1920 video');
    assert.equal(made.audioCodec, 'aac');
    assert.ok(Math.abs(made.duration - c.seconds) < 1.5, `file is ${made.duration}s, record says ${c.seconds}s`);
    const pack = await text(job.folder, 'upload pack', `${c.title}.txt`);
    for (const part of [`TITLE`, `\n${c.title}\n`, 'MORE HOOK TITLES', 'DESCRIPTION', 'TAGS', 'HASHTAGS', 'What is said:', 'Why the AI picked this moment: test moment']) assert.ok(pack.includes(part), `pack is missing: ${part}`);
    assert.doesNotMatch(pack, /NO AUTOMATIC TITLE|NOTE: the AI wrote no usable title/);
  }
  for (let i = 1; i < job.clips.length; i++) assert.ok(job.clips[i].start >= job.clips[i - 1].end, 'clips do not overlap');
  assert.deepEqual(await names(job.folder, 'upload pack'), ['ALL CLIPS.txt', 'GTA 6 - Scene 1 From The Mission.txt', 'GTA 6 - Scene 2 From The Mission.txt', 'upload pack.csv']);
  const all = await text(job.folder, 'upload pack', 'ALL CLIPS.txt');
  assert.match(all, /^2 clips from: my recording\n/);
  assert.match(await text(job.folder, 'upload pack', 'upload pack.csv'), /^"file","title","alt titles"/);

  // the transcript files, and the record
  assert.deepEqual(await names(job.folder, 'transcripts'), ['transcript.json', 'transcript.srt', 'transcript.txt']);
  assert.match(await text(job.folder, 'transcripts', 'transcript.txt'), /^\[00:00\] Line 0 of the story/);
  const meta = JSON.parse(await text(job.folder, 'job info', 'job.json'));
  assert.deepEqual([meta.status, meta.number, meta.source, meta.keywords.main, meta.clips.length, meta.download], ['done', 1, 'local', 'GTA 6', 2, null]);
  assert.ok(meta.started && meta.finished && meta.transcript.words >= 40 && meta.log === undefined, 'the record holds facts only, not the live log');
  assert.ok(!JSON.stringify(meta).includes('dummy-'), 'no key in the record');
  const log = await text(job.folder, 'job info', 'log.txt');
  for (const line of ['Job folder:', 'Transcript saved: 8 sentences', 'moment', 'Main keyword: "GTA 6"', 'On-screen subtitles are off ("Look at the picture" is unticked)', 'Clip format: vertical 1080×1920, blurred background', 'Titles written for 2 clips', 'DONE — 2 clips saved in:']) assert.ok(log.includes(line), `log is missing: ${line}`);

  // the real flow asked its three questions — and never the network
  assert.ok(llm.asked.some((q) => /Find \d+ of the BEST moments/.test(q)), 'moments were asked');
  assert.ok(llm.asked.some((q) => /Find the main search keyword/.test(q)), 'the keyword was asked');
  assert.ok(llm.asked.some((q) => /^For every clip below/m.test(q)), 'titles were asked');
  assert.equal(stt.calls.length, 1);

  // the job is listed with its date, its clips and the keyword
  const listed = await app.storage.listJobs(dataDir);
  assert.deepEqual(listed.map((j) => [j.number, j.clips, j.status, j.created, j.hasDownload]), [[1, 2, 'done', meta.started, false]]);
});

test('the same video again: a new job number, the saved transcript is reused, nobody transcribes twice', async () => {
  const llm = makeStandInLlm();
  const stt = makeStandInTranscribe();
  const job = await waitFor(await app.jobRunner.startJob({ localPath: video, topic: 'GTA 6 secret mission', clipsWanted: 1, minLen: 5, maxLen: 15, vision: false }, { llm: llm.llm, transcribe: stt.transcribe }));
  assert.equal(job.status, 'done', job.error);
  assert.deepEqual([job.number, job.folderName, job.clips.length], [2, '002 - my recording', 1]);
  assert.equal(stt.calls.length, 0); // the transcript was saved by job 1
  assert.ok(job.log.some((l) => /Using the transcript saved from an earlier run \(8 sentences\)/.test(l)));
  assert.deepEqual((await names(dataDir)).filter((n) => /^00\d/.test(n)), ['001 - my recording', '002 - my recording']);
});

test('a job where no speech is found fails clearly: the empty folder is removed, the failure is logged, the next job runs', async () => {
  const job = await waitFor(await app.jobRunner.startJob({ localPath: video, clipsWanted: 1, minLen: 5, maxLen: 15, vision: false, language: 'ur' }, { llm: makeStandInLlm().llm, transcribe: async () => ({ segments: [], language: 'ur' }) }));
  // (another language than the saved transcript: the stand-in is asked, and finds nothing)
  assert.equal(job.status, 'error');
  assert.match(job.error, /No speech was found in this video/);
  assert.equal(job.clips.length, 0);
  assert.equal(job.folder, null); // nothing worth keeping
  assert.deepEqual((await names(dataDir)).filter((n) => /^00\d/.test(n)), ['001 - my recording', '002 - my recording']); // no empty folder left
  assert.match(await text(dataDir, 'failed jobs log.txt'), /Job 003 — my recording[\s\S]*No speech was found in this video/);
  assert.deepEqual(await names(workDir), []);

  // the next job is not blocked by the failed one
  const next = await waitFor(await app.jobRunner.startJob({ localPath: video, topic: 'GTA 6', clipsWanted: 1, minLen: 5, maxLen: 15, vision: false }, { llm: makeStandInLlm().llm, transcribe: makeStandInTranscribe().transcribe }));
  assert.equal(next.status, 'done', next.error);
});

test('only one job runs at a time; a request that cannot start a job is refused before anything happens', async () => {
  // impossible requests are refused without touching anything
  await assert.rejects(app.jobRunner.startJob({ url: 'not a link' }), /valid YouTube link/);
  await assert.rejects(app.jobRunner.startJob({ localPath: path.join(dir, 'nope.mp4') }), /File not found/);
  await writeFile(path.join(dir, 'notes.txt'), 'not a video'); // it exists, so the next check is what it is
  await assert.rejects(app.jobRunner.startJob({ localPath: path.join(dir, 'notes.txt') }), /does not look like a video file/);
  await assert.rejects(app.jobRunner.startJob({ localPath: video, minLen: 60, maxLen: 30 }), /must be bigger/);
  assert.deepEqual((await names(dataDir)).filter((n) => /^0\d\d/.test(n)).length, (await app.storage.listJobs(dataDir)).length, 'no folder was made for a refused request');

  // a job that waits for the stand-in speech-to-text…
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = await app.jobRunner.startJob({ localPath: video, clipsWanted: 1, minLen: 5, maxLen: 15, vision: false }, { llm: makeStandInLlm().llm, transcribe: async () => { await gate; return { segments: makeSegments(40, 5), language: 'en' }; } });
  assert.equal(slow.status, 'running');
  // …blocks a second one (this guard comes before any other check, so a running job is never disturbed)
  await assert.rejects(app.jobRunner.startJob({ localPath: video }), /A job is already running — wait for it to finish first\./);
  await assert.rejects(app.jobRunner.startJob({ url: 'not a link' }), /A job is already running/);
  release();
  await waitFor(slow);
  assert.equal(slow.status, 'done', slow.error);

  // impossible numbers are brought into range instead of failing
  // impossible numbers are brought into range instead of failing (the video is 40 seconds long, so 200 clips cannot fit)
  const clamped = await app.jobRunner.startJob({ localPath: video, clipsWanted: 9999, minLen: 1, maxLen: 9999, quality: 7, layout: 'square' }, { llm: makeStandInLlm().llm, transcribe: makeStandInTranscribe().transcribe });
  assert.deepEqual([clamped.clipsWanted, clamped.clipsRequested, clamped.minLen, clamped.maxLen, clamped.quality, clamped.layout, clamped.keepVideo, clamped.vision], [200, 200, 5, 300, 720, 'blur', true, true]); // the owner's default format: blurred background
  await waitFor(clamped);
  assert.equal(clamped.status, 'done', clamped.error);
  assert.ok(clamped.clips.length >= 1 && clamped.clips.length <= 8, `a 40-second video holds at most 8 clips of 5 seconds: ${clamped.clips.length}`);
  assert.match(clamped.notice, /You asked for 200 clips — \d+ (was|were) made\. A video of this length can hold at most 8 separate clips of 5 or more seconds\./);
  // this job ran with the default settings, so the "Look at the picture" switch was ON: the subtitles were really read (this test video shows none)
  assert.ok(clamped.log.some((l) => /No on-screen subtitles (found in this video|in the first \d+ clips)/.test(l)), `the subtitle step did not run: ${clamped.log.filter((l) => /subtitle/i.test(l)).join(' | ')}`);
  assert.ok(clamped.clips.every((c) => c.subtitles === ''));
  assert.ok(clamped.log.some((l) => /this video can hold at most 8 separate clips of 5\+ seconds — making 8 instead of 200/.test(l)));
});

test('a clip that cannot be cut is skipped and reported; only when no clip can be cut does the step fail', async () => {
  const folder = path.join(dataDir, '090 - Cut failure');
  await app.storage.createJobFolders(folder);
  const dims = await app.video.probeFile(video);
  const logs = [];
  const ctxOf = (sourceFile) => ({ j: { folder, title: 'my recording', source: 'local', topic: 'GTA 6', duration: 40, clipsWanted: 2, clipsRequested: 2, minLen: 5, maxLen: 15, quality: 720, layout: 'fill', vision: false, notice: '', clips: [], description: '', tags: [] }, log: (m) => logs.push(m), setPhase: () => {}, work: workDir, cookieArgs: [], sourceFile, dims, segments: makeSegments(40, 5), llm: makeStandInLlm().llm });
  // the path of the second clip is blocked by a folder of that name → that clip cannot be made, the first one can
  await mkdir(path.join(folder, 'clips', 'GTA 6 - Scene 2 From The Mission.mp4'));
  const ctx = ctxOf(video);
  await app.makeClips(ctx);
  assert.deepEqual(ctx.j.clips.map((c) => c.title), ['GTA 6 - Scene 1 From The Mission']);
  assert.match(ctx.j.notice, /1 clip could not be cut and was skipped\./);
  assert.ok(logs.some((l) => /could not cut this clip/.test(l)));
  const files = (await readdir(path.join(folder, 'clips'), { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name).sort();
  assert.deepEqual(files, ['GTA 6 - Scene 1 From The Mission.mp4']); // no half-written file is left behind
  assert.match(await text(folder, 'upload pack', 'ALL CLIPS.txt'), /^1 clip from: my recording\n/);
  assert.deepEqual(await names(folder, 'upload pack'), ['ALL CLIPS.txt', 'GTA 6 - Scene 1 From The Mission.txt', 'upload pack.csv']);
  // when not one clip can be made (the video is gone), the step fails with a clear message
  const broken = ctxOf(path.join(dir, 'not-there.mp4'));
  await assert.rejects(app.makeClips(broken), /No clips could be cut — read the lines above for the reason\./);
  assert.deepEqual(broken.j.clips, []);
});

test('a saved YouTube video is reused only when it is tall enough for the chosen quality', async () => {
  // an earlier job that saved a 480-tall copy of video "abc"
  const earlier = path.join(dataDir, '097 - Earlier');
  await app.storage.createJobFolders(earlier);
  const saved = await makeTestVideo(path.join(earlier, 'downloads', 'saved.mp4'), { seconds: 4, width: 854, height: 480 });
  await app.storage.writeJson(path.join(earlier, 'job info', 'job.json'), { number: 97, title: 'Earlier', source: 'youtube', videoId: 'abc', status: 'done', download: { file: 'downloads/saved.mp4' } });
  const newJob = path.join(dataDir, '098 - New');
  await app.storage.createJobFolders(newJob);
  const mk = (quality, bestHeight) => ({ j: { source: 'youtube', title: 'New', folder: newJob, videoId: 'abc', quality, bestHeight, keepVideo: false, download: null }, log: () => {}, setPhase: () => {}, work: workDir, cookieArgs: [], sourceFile: null, dims: { width: 0, height: 0 } });

  // 480p asked (and YouTube has up to 2160p): the saved 480p copy is good enough → reused, nothing downloaded
  const ok = mk(480, 2160);
  const okLines = [];
  ok.log = (m) => okLines.push(m);
  await app.jobSource.getVideo(ok);
  assert.equal(ok.j.download?.reusedFrom, 97);
  assert.deepEqual(okLines, ['Reusing the video saved in job 097 — no new download.']);
  assert.equal((await app.video.probeFile(ok.sourceFile)).height, 480);
  assert.equal(ok.j.download.file, path.join('downloads', 'New.mp4'));
  const same = await app.video.probeFile(saved);
  assert.deepEqual([same.width, same.height], [854, 480]);

  // 720p asked: the 480p copy is NOT reused (it would give soft clips); this job saves no video, so nothing else happens
  const low = mk(720, 2160);
  const lines = [];
  low.log = (m) => lines.push(m);
  await app.jobSource.getVideo(low);
  assert.equal(low.sourceFile, null);
  assert.equal(low.j.download, null);
  assert.deepEqual(lines, []);

  // a saved copy that cannot be read any more is named in the log and ignored — the job is not lost
  const brokenSave = path.join(dataDir, '096 - Damaged copy');
  await app.storage.createJobFolders(brokenSave);
  await writeFile(path.join(brokenSave, 'downloads', 'broken.mp4'), 'THIS IS NOT A VIDEO');
  await app.storage.writeJson(path.join(brokenSave, 'job info', 'job.json'), { number: 96, title: 'Damaged', source: 'youtube', videoId: 'zzz', status: 'done', download: { file: 'downloads/broken.mp4' } });
  const damaged = { j: { source: 'youtube', title: 'New', folder: newJob, videoId: 'zzz', quality: 480, bestHeight: 2160, keepVideo: false, download: null }, log: (m) => damagedLines.push(m), setPhase: () => {}, work: workDir, cookieArgs: [], sourceFile: null, dims: { width: 0, height: 0 } };
  const damagedLines = [];
  await app.jobSource.getVideo(damaged);
  assert.equal(damaged.sourceFile, null);
  assert.deepEqual(damagedLines, ['The video saved in job 096 (096 - Damaged copy/downloads/broken.mp4) could not be read — it is ignored.']);

  // 720p asked but YouTube itself has this video only in 480p: the saved copy is the best there is → reused
  const bestThereIs = mk(720, 480);
  await app.jobSource.getVideo(bestThereIs);
  assert.equal(bestThereIs.j.download?.reusedFrom, 97);
  assert.ok(bestThereIs.sourceFile);
});
