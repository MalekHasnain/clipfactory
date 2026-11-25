# ClipFactory — Knowledge Base for AI Agents

> Purpose: any AI agent (ZCode, Claude, …) working in this folder should read THIS file first.
> It describes how the app really works, as checked against the code on **2026-11-25**.
> Rule from the owner: this file is a claim, not truth — check the code or a measurement before
> relying on anything load-bearing.

## What this app is
A local web app for MALIK (non-technical owner). It turns a YouTube link or a local video file
(OBS recording, download) into **vertical Shorts** (1080×1920) with search-keyword titles.
It replaced a paid app (ClipSonic) whose developer never activated it. No licence logic of any
kind; own code + free tools.

## Where things live
| What | Where |
|---|---|
| App code | `~/Jarvis/clipfactory/` (this folder) |
| Jobs (all results) | `/Users/mac/clipfactory/` — one folder per video job |
| Start on the Mac | double-click `Start ClipFactory.command` → http://localhost:4788 |
| Keys | `.env` in this folder (`ZAI_API_KEY`, `GROQ_API_KEY`; chmod 600; NEVER print the values) |
| Whisper models | `models/ggml-large-v3-turbo.bin` (1.6 GB) + `models/ggml-silero-v5.1.2.bin` (speech detection) |
| Transcript cache | `.cache/<sha1 of key>.json` — key = `yt:<videoId>` or `file:<path>|<size>|<mtime>` |
| Temp files | `work/<job id>/` — removed when a job finishes |
| Jobs from before 2026-11-25 | `exports/<old id>-<slug>/` (old layout, kept as archive) |
| Tests | `tests/` — `node --test tests/` → 140 tests: 137 always, 3 only with `CLIPFACTORY_E2E=1` |

### Job folder layout
```
/Users/mac/clipfactory/
  001 - <full YouTube video title>/        (local file: the file name is the title)
    clips/            one "<title>.mp4" per clip — VERTICAL 1080×1920; the FILE NAME IS THE TITLE
    upload pack/      one "<title>.txt" per clip + ALL CLIPS.txt + upload pack.csv
    transcripts/      transcript.txt ([MM:SS] or [H:MM:SS] lines), transcript.json, transcript.srt
    downloads/        the full video (when it was downloaded), named after the title
    job info/         job.json (settings, clips, timings) and log.txt (the job's step log)
    job info/first run clips/    only when clips of an older run were kept (with a README.txt)
    job info/replaced clips/<n>/ only when clips were re-cut into another format (old ones archived)
    clips - blurred background/  only when a second format was made with scripts/recut-job-clips.mjs
  failed jobs log.txt                     appended when a job fails
```

## Architecture (zero npm dependencies — Node 20+)
| File | Job |
|---|---|
| `server.mjs` | HTTP server on 127.0.0.1:4788. Serves the page and the JSON API. Runs `recoverAfterRestart()` inside the listen callback. |
| `lib/config.mjs` | Paths and key storage. `CLIPFACTORY_DATA_DIR`, `_WORK_DIR`, `_CACHE_DIR`, `_ENV_FILE`, `_PORT` env vars redirect them (used by tests). `models/` cannot be redirected. |
| `lib/jobRunner.mjs` | Checks a job request, keeps the one current job, runs the steps. |
| `lib/jobSource.mjs` | Steps 1–4: video facts → job folder → the video → the transcript. |
| `lib/makeClips.mjs` | Step 5: moments → keywords → titles → clips → upload packs. |
| `lib/jobEnd.mjs` | After a job: record, keep/remove the folder. At the next start: interrupted jobs, leftovers. |
| `lib/video.mjs` | yt-dlp / ffmpeg / ffprobe: facts, downloads, cutting into the clip format, frames. |
| `lib/transcribe.mjs` | Speech-to-text (local Whisper, Groq as fallback) and all transcript cleaning. |
| `lib/transcriptStore.mjs` | Saved transcripts (a video is never transcribed twice). |
| `lib/moments.mjs` | AI moment-finding; honours the asked clip count. |
| `lib/titles.mjs` | Pure title rules: one title shape, length, keyword first, file name, unique names, tags, hashtags. |
| `lib/keywords.mjs` | Main keyword + focus keywords of a video (AI, with plain fallbacks). |
| `lib/titleWriter.mjs` | Asks the AI for titles/hook titles/descriptions/tags and checks every answer against the rules. |
| `lib/packs.mjs` | The text pack per clip and the CSV. |
| `lib/llm.mjs` | Z.AI first, Groq fallback; patient retries; picture descriptions. Addresses and wait times can be redirected for tests (`CLIPFACTORY_ZAI_BASE`, `_GROQ_BASE`, `_AI_WAIT_MS`). |
| `lib/vision.mjs` | Looks at frames of quiet clips. |
| `lib/clips.mjs` | Pure clip rules: sentence-edge cuts, min/max length, overlaps, shortfall text. |
| `lib/storage.mjs` | Job folders: numbering, safe names, listing, finding a saved video. |
| `lib/tools.mjs` | Running outside programs, time helpers, clean shutdown. |
| `public/index.html` | The whole screen (plain HTML/JS, polls `/api/state` every 1.5 s). |
| `scripts/keep-old-clips.mjs` | Moves the clips of an old-layout job into the new job folder. |
| `scripts/refit-job-titles.mjs` | Brings an existing job's titles/file names in line with the current title rules. |
| `scripts/recut-job-clips.mjs` | Re-cuts an existing job's clips into another clip format (old clips archived). |

## API (all JSON)
- `GET /api/state` → `{ hasKey, hasZai, hasGroq, whisper, dataDir, job }`
- `GET /api/jobs` → `{ jobs: [{ number, folder, title, clips, status, created, hasDownload, … }] }`
- `GET /api/localfiles` → newest videos in ~/Movies, ~/Movies/OBS, ~/Videos, ~/Downloads, ~/Desktop
- `POST /api/job` — YouTube: `{ url, clipsWanted, minLen, maxLen, quality?, layout?, keepVideo?, vision?, language?, useCookies? }`;
  local file: `{ localPath, topic?, …same settings }`. One job at a time.
  `layout` = `fill` (default) | `blur` | `landscape`; `quality` = 720 (default) | 1080 | 1440 | 2160 | 480.
- `POST /api/key` `{ key }` — a Groq key (`gsk_…`) or a Z.AI key; the other key is kept.
- `POST /api/open` `{}` or `{ number }` — opens the jobs folder or one job folder; nothing else can be opened.

Safety rules in the server: answers only on `localhost`/`127.0.0.1` (Host header checked), refuses
requests sent from other websites (Origin header checked), accepts only JSON posts, binds to
`127.0.0.1` so other devices on the network cannot reach it.

## How a job runs (the rules that matter)
1. **Info** — `yt-dlp -J` (title, length, description, tags, video id) or `ffprobe` for a file.
   A live stream is refused (wait for the VOD). The number of clips is capped at `floor(length / minLen)`.
2. **Job folder** — next free number + full video title (up to 120 characters; forbidden name characters swapped).
3. **Video** — local file as it is. YouTube: the full video is downloaded once, up to the chosen
   quality, into `downloads/` and kept (up to 1080p ordinary H.264 MP4 when YouTube has it; above
   that AV1/VP9). If an earlier job already saved the same video id, it is hard-linked (no second
   download). The job record is saved again as soon as the download is in place. With
   `keepVideo: false` only the audio is downloaded and each clip is downloaded as a piece.
4. **Transcript** — reused when a saved transcript exists that was made with the same asked
   language (an old save without the `engine` mark, an empty one, or one in another language is not
   trusted). Otherwise: best audio track → 25-min chunks → local `whisper-cli` (word timing
   `-ml 1 -sow`, Silero speech detection when the model file exists, English style prompt when the
   language is English, detected once per video) → words joined into sentences → cleaning.
   Without Whisper: Groq `whisper-large-v3-turbo`. An empty result is never saved.
5. **Moments** — the transcript is split into parts (≤ 15 000 characters each, and at least one
   part per 8 clips wanted); each part is asked for candidates; up to 4 rounds, stopping at the
   first round that adds nothing; a final choosing step picks the best. A candidate needs at least
   3 spoken words where it starts, is snapped to sentence edges and must respect min/max seconds.
   Parts with fewer than 40 words are skipped when the whole transcript has 200+ words.
   Fewer clips than asked → `job.notice` says why — truthfully: "the AI service did not answer for
   N of M parts — start the job again" (when that is the case) or "could not find more separate
   moments with speech".
6. **Keywords** — one AI call from the video title/description/tags. For a local file: the owner's
   `topic`, else the start of the transcript. Fallback: first words of the title; a file name that
   is only a date or "recording" gives no main keyword (nothing meaningless is forced into titles).
7. **Titles** — up to 8 clips per AI call, using only each clip's transcript excerpt and — for
   clips with fewer than 30 spoken words — a picture description (needs a Z.AI key and a saved or
   local video; two frames when fewer than 8 words). Rules checked in code: 20–60 characters; the
   shape `<main keyword> - <what happens>` (so the title is exactly the file name); up to 4 hook
   titles (5 are asked); the main keyword is always first among the tags; titles and file names
   are unique. Unusable answers are replaced by a plain title from the clip text; a clip with no
   speech and no picture description gets `<keyword> - Moment <n>` and a note in its pack.
8. **Clips** — re-encoded with libx264 veryfast CRF 20, AAC 128k, source frame rate kept.
   Default format `fill`: the middle of the picture zoomed to 1080×1920 (the whole phone screen).
   `blur`: the whole picture sharp in the middle over a blurred copy of itself, 1080×1920.
   `landscape`: the original wide picture, at most `quality` lines tall.
   A zoomed clip from a 720p/1080p video has to be enlarged, so it looks soft — the log says so.
   With a saved/local video: cut from that file. Without: each clip is downloaded as a piece from
   YouTube (exact cut; keyframe cut as fallback) and then shaped like any clip.
   A clip that cannot be cut is skipped and reported; the job fails only if no clip could be cut.
9. **End** — job.json + log.txt saved; each clip's `layout`, `width`, `height` are in the record.
   On failure the job folder is removed when it holds no clip and no download; the log is appended
   to `failed jobs log.txt`.

## Numbers measured on this Mac (M1) — 2026-11-25
- 72-min YouTube video, 1080p: full download 1 780 MB in 345 s (≈ 5 MB/s).
- Transcription of that 72-min video (little speech): 476 sentences in 126 s. A 5-min video with
  continuous speech: 30–48 s; a 5-min part without speech: about 6 s.
- Dense-speech video: 5-min 1080p download 11 s (35 MB).
- Job 001 (72 min, 25 clips, 1080p60, landscape): moments 46 s, titles 64 s, cutting 298 s.
- libx264 veryfast beat VideoToolbox in a 30-s test (1.8 s vs 2.7–3.4 s).
- Z.AI: `glm-4.6` for text (JSON mode, thinking off), `glm-4.6v` for pictures (~10 s per call).
  `glm-5.3` exists on the key but cannot switch thinking off (HTTP 400) — not used.

## Known behaviours (by design, not bugs)
- "You asked for N clips — M were made." — either the AI service did not answer for some parts
  (start again) or the video has no more separate moments with speech.
- **Videos without commentary** (gameplay): the transcript holds only game dialogue. Job 001's
  video has 16.9 minutes of speech in 72.7 minutes; 25 clips of 20–60 s with speech is close to
  its ceiling (using every second of speech gives roughly 18–26). Quiet clips get their title from
  the picture. For 40 clips from such a video the app would need to judge action on screen — not built.
- **Zoomed vertical clips look soft from 720p/1080p video** (the picture is enlarged). The blurred
  background style stays sharp at any quality. Owner's choice: 720p downloads are fine.
- The AI's hearing of game dialogue is not word-perfect; the game's own on-screen subtitles would
  be a better source (not built).
- Groq free tier (only used when Whisper is not installed): ~7 200 audio-seconds per hour and
  8 000 tokens per minute — waited out, so long videos are slow there.
- Closing the app while a job runs stops its downloads. At the next start the interrupted job is
  marked; it is kept when it holds clips or the downloaded video (the record is pointed at that
  video, so nothing is downloaded twice).

## Battle scars (fixed — keep fixed)
- **Invented transcript text.** Whisper repeats made-up sentences on music/silence (934 of 1 594
  lines in one GTA video) and drifts into German on low-quality audio. Fixes: best audio track
  (not the smallest), Silero speech detection, filters in `cleanSegments` (a line 6+ times in a
  row; groups of sign-off lines; sound tags; foreign-language words that are never English — the
  list must not contain place names like "los"/"las" or English words like "dove"/"chose").
  Never go back to `worstaudio` or transcription without speech detection.
- **Only a–z letters.** The cleaner once dropped every line of Urdu/Hindi/Arabic: text comparison
  must keep `\p{L}` letters of every language.
- **Empty transcript saved.** "No speech" was cached forever. Never save or trust an empty transcript.
- **Whisper's own segments are too coarse.** Fix: `-ml 1 -sow` word timing + style prompt, then `wordsToSentences`.
- **Wrong shortfall reason.** A failing AI part was reported as "no more moments". Parts are counted.
- **Silent cap of 10 clips.** The first engine lowered any request to 10. Now up to 200.
- **Landscape "Shorts".** The first v2 cut wide clips. Clips are 1080×1920 by default now.
- **Transcript lines glued together** (`cur.t` vs `cur.start` typo) — the AI lost all timestamps. Caught by a test.
- **Folder name cut one word short** whenever a forbidden character was removed; capped at 80 characters. Now the whole title (≤ 120).
- **Title shape:** a colon after the keyword cannot live in a file name → titles are `<keyword> - <text>`.
  Character classes: `[\s:|\\-–—]` is NOT "space, colon, pipe, dash" — `\\-` starts a huge range; write the hyphen last: `[\s:|–—-]`.
- **Blurred background needs `-filter_complex`** with a labelled result, not `-vf` (it reads the picture twice).
- **`parseArgs` options need `{ type: 'string' }`**, not `'string'` — the re-cut script failed until tested on a throwaway job.
- **YouTube videos with several sound tracks** name them `140-1`, `140-0`: `-f 401+140` silently falls back to audio-only.
- **A test once ran against the real jobs folder** because an app file was imported before the
  paths were redirected. Rule for tests: no app import on top — set `CLIPFACTORY_*` env vars first,
  then `await import(...)`, and assert the private paths before calling anything.
- `ffmpeg -vf scale=-2:min(1080\,ih)` fails (commas split filter chains) — probe the height instead.
- Always pass `-y` to ffmpeg: without it ffmpeg can wait forever on "overwrite?".

## Quick diagnostics
- Is it up? `curl -s localhost:4788/api/state` (keys present, Whisper, data dir, current job)
- Jobs on disk: `ls "/Users/mac/clipfactory"`; a job's story: `<job>/job info/log.txt`
- Tests: `cd ~/Jarvis/clipfactory && node --test tests/` · complete job with the real AI:
  `CLIPFACTORY_E2E=1 node --test tests/e2e.job.test.mjs` (macOS, network, ~1.5 min)
- Smoke test (19-s video with speech, ~40 s):
  `curl -s -X POST localhost:4788/api/job -H 'Content-Type: application/json' -d '{"url":"https://www.youtube.com/watch?v=jNQXAC9IVRw","clipsWanted":1,"minLen":5,"maxLen":15,"keepVideo":false}'`
- Practice without touching the real jobs folder:
  `CLIPFACTORY_PORT=4799 CLIPFACTORY_DATA_DIR=/tmp/cf-jobs CLIPFACTORY_WORK_DIR=/tmp/cf-work node server.mjs`
- Re-cut an old job's wide clips into vertical Shorts (old clips are archived):
  `node scripts/recut-job-clips.mjs "<job folder>" --layout fill` (or `blur`, with `--into "<sub-folder>"` for a second set)
- The in-app browser's screenshot times out on this app; headless Chrome works, but crops pictures
  below ~500 px width — measure overflow with `setViewportSize` + `evaluate` instead.

## Not done / open
- **Windows build** (`~/Desktop/ClipFactory-Windows.zip`) still contains the OLD engine of
  2026-11-19 (no job folders, no keyword titles, 10-clip cap, wide clips). Not rebuilt.
- Not built: live-stream recording mode, burned-in captions, reading the game's on-screen
  subtitles, choosing moments by what happens on screen.
- Off-Mac copy of this repo: none (local git only; branch `work/v1.3-engine`, no remote).
- `work/20261119161606` still holds a 3.4 GB partial download of an old test (the app removes
  such leftovers 14 days after they were made; ask before removing it by hand).
- yt-dlp prints "n challenge solving failed: Some formats may be missing" — downloads work but
  may be slower; its solver piece is an install (owner's approval needed).
- Job 001 also has `clips - blurred background/` (second vertical style, made with the re-cut script).

## Change rules
- Keep files small and single-purpose (largest is ~220 lines); zero npm dependencies.
- After any change: `node --test tests/` must stay green; restart the server; run the smoke test
  or a practice job on the private server; show the output.
- New working parts need automatic tests, including failure cases. Scripts that move or replace
  files are tried on throwaway folders first.
- Local commits on the working branch, by file path. Never print keys. Owner is non-technical:
  simple English on screen, no manual terminal steps.

## History
- 2026-11-19 v1–v1.3 — first engine (Groq, then Z.AI + local Whisper), local file import, Windows bundle.
- 2026-11-25 v2 — numbered job folders in `/Users/mac/clipfactory`, keyword titles as file names,
  upload packs, honest clip counts (no cap), clean transcripts, picture look-up, fresh review fixed.
- 2026-11-25 v2.1 — **vertical Shorts** (1080×1920 by default, three formats), 720p default download, scripts to re-cut and refit existing jobs.
