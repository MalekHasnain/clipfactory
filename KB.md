# ClipFactory — Knowledge Base for AI Agents

> Purpose: any AI agent (ZCode, Claude, …) working in this folder should read THIS file first.
> It describes how the app really works, as checked against the code on **2026-11-25**.
> Rule from the owner: this file is a claim, not truth — check the code or a measurement before
> relying on anything load-bearing.

## What this app is
A local web app for MALIK (non-technical owner). It turns a YouTube link or a local video file
(OBS recording, download) into short clips with search-keyword titles. It replaced a paid app
(ClipSonic) whose developer never activated it. No licence logic of any kind; own code + free tools.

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
| Tests | `tests/` — run with `node --test tests/` (84 tests, no dependencies) |

### Job folder layout
```
/Users/mac/clipfactory/
  001 - <full YouTube video title>/        (local file: the file name is the title)
    clips/            one "<title>.mp4" per clip — the FILE NAME IS THE TITLE (no numbers in front)
    upload pack/      one "<title>.txt" per clip + ALL CLIPS.txt + upload pack.csv
    transcripts/      transcript.txt ([MM:SS] lines), transcript.json, transcript.srt
    downloads/        the full video (when it was downloaded), named after the title
    job info/         job.json (settings, clips, timings) and log.txt (the job's step log)
  failed jobs log.txt                     appended when a job fails
```

## Architecture (zero npm dependencies — Node 20+)
| File | Job |
|---|---|
| `server.mjs` | HTTP server on 127.0.0.1:4788. Serves the page and the JSON API. |
| `lib/config.mjs` | Paths and key storage. Every path can be redirected with `CLIPFACTORY_*` env vars (used by tests). |
| `lib/pipeline.mjs` | Runs one job: `readInfo → openJobFolder → getVideo → getTranscript → makeClips`, then `tidyUp`. Also `recoverAfterRestart()`. |
| `lib/video.mjs` | yt-dlp / ffmpeg / ffprobe: video facts, full download, audio download, cutting, frames. |
| `lib/transcribe.mjs` | Speech-to-text (local Whisper, Groq as fallback) and all transcript cleaning. |
| `lib/transcriptStore.mjs` | Saved transcripts (a video is never transcribed twice). |
| `lib/moments.mjs` | AI moment-finding; honours the asked clip count. |
| `lib/titles.mjs` | Keywords, titles (file name = title), upload packs, CSV. |
| `lib/llm.mjs` | Z.AI first, Groq fallback; patient retries; picture descriptions. |
| `lib/vision.mjs` | Looks at frames of quiet clips. |
| `lib/clips.mjs` | Pure clip rules: sentence-edge cuts, min/max length, overlaps, shortfall text. |
| `lib/storage.mjs` | Job folders: numbering, safe names, listing, finding a saved video. |
| `lib/tools.mjs` | Running outside programs, time helpers, clean shutdown. |
| `public/index.html` | The whole screen (plain HTML/JS, polls `/api/state` every 1.5 s). |

## API (all JSON)
- `GET /api/state` → `{ hasKey, hasZai, hasGroq, whisper, dataDir, job }`
- `GET /api/jobs` → `{ jobs: [{ number, folder, title, clips, status, created, hasDownload, … }] }`
- `GET /api/localfiles` → newest videos in ~/Movies, ~/Movies/OBS, ~/Videos, ~/Downloads, ~/Desktop
- `POST /api/job` — YouTube: `{ url, clipsWanted, minLen, maxLen, quality?, keepVideo?, vision?, language?, useCookies? }`;
  local file: `{ localPath, topic?, …same settings }`. One job at a time.
- `POST /api/key` `{ key }` — a Groq key (`gsk_…`) or a Z.AI key; the other key is kept.
- `POST /api/open` `{}` or `{ number }` — opens the jobs folder or one job folder; nothing else can be opened.

Safety rules in the server: answers only on `localhost`/`127.0.0.1` (Host header checked), refuses
requests sent from other websites (Origin header checked), accepts only JSON posts, binds to
`127.0.0.1` so other devices on the network cannot reach it.

## How a job runs (the rules that matter)
1. **Info** — `yt-dlp -J` (title, length, description, tags, video id) or `ffprobe` for a file.
   A live stream is refused (wait for the VOD). Asked clips are capped at `floor(length / minLen)`.
2. **Job folder** — next free number + full video title (forbidden name characters swapped).
3. **Video** — local file as is; YouTube: the full video is downloaded once (≤ chosen quality,
   ordinary MP4) into `downloads/` and kept. If an earlier job already saved the same video id,
   it is hard-linked (no second download). With `keepVideo: false` only the audio is downloaded.
4. **Transcript** — from the saved transcript if there is one with an `engine` mark. Otherwise:
   best audio track → 25-min chunks → local `whisper-cli` (word timing, speech detection via
   Silero VAD when `models/ggml-silero-v5.1.2.bin` exists, style prompt in English) → words joined
   into sentences → cleaning. Without Whisper: Groq `whisper-large-v3-turbo`.
5. **Moments** — the transcript is split into parts (≤ 15 000 characters each, and at least one
   part per 8 clips wanted); each part is asked for candidates; more rounds while clips are
   missing (max 4); a final choosing step picks the best. Every candidate must sit inside real
   speech, is snapped to sentence edges and must respect min/max seconds. Fewer clips than asked
   → `job.notice` explains why (shown on screen).
6. **Keywords** — one AI call: main keyword + focus keywords from the video title/description/tags.
   For a local file the owner's `topic` is used, else the topic is read from the transcript; a
   file name that is only a date gives no main keyword (nothing meaningless is forced in).
7. **Titles** — groups of 8 clips per AI call, using only the clip's transcript excerpt and
   (for clips with < 30 spoken words) a picture description. Rules checked in code:
   30–60 characters, main keyword first (prepending it when missing), no hashtags/emoji,
   unique titles and file names. Unusable answers are replaced by a plain title from the clip text.
8. **Clips** — `ffmpeg -ss/-to` re-encode (libx264 veryfast CRF 20, AAC 128k) from the local file;
   without a saved video: `yt-dlp --download-sections` (exact cut, then keyframe cut as fallback).
   A clip that cannot be cut is skipped and reported; the job fails only if no clip could be cut.
9. **End** — job.json + log.txt saved. On failure the job folder is removed when it holds no clip
   and no download; the log is appended to `failed jobs log.txt`.

## Numbers measured on this Mac (M1) — 2026-11-25
- Downloading a 5-min 1080p video: 11 s (35 MB). A 72-min video takes minutes (network-bound).
- Transcription: 5 min of dense speech in 30–48 s (model load included); 5 min without speech in about 6 s.
- Cutting one clip locally: 2–4 s. libx264 veryfast beat VideoToolbox in a 30-s test (1.8 s vs 2.7–3.4 s).
- Z.AI: `glm-4.6` for text (JSON mode, thinking off), `glm-4.6v` for pictures (~10 s per call).
  `glm-5.3` exists on the key but cannot switch thinking off (HTTP 400) — not used.

## Known behaviours (by design, not bugs)
- "You asked for N clips — M were made." — the AI could not find more separate moments inside
  real speech, or the video is too short for N clips of that length. It is always stated.
- Videos without commentary (gameplay): the transcript holds only game dialogue. Moments can
  only be picked where someone speaks; quiet clips get their title from the picture.
- Groq free tier (only used when Whisper is not installed): ~7 200 audio-seconds per hour and
  8 000 tokens per minute — the app waits these out, so long videos are slow there.
- Closing the app while a job runs stops its downloads. At the next start the interrupted job is
  marked; it is kept when it holds clips or the downloaded video.

## Battle scars (fixed — keep fixed)
- **Invented transcript text.** Whisper repeats made-up sentences on music/silence (934 of 1 594
  lines in one GTA video) and drifts into German on low-quality audio. Fixes: best audio track
  (not the smallest), Silero speech detection, repeat/known-phrase/sound-tag filters in
  `cleanSegments`, language-drift filter for a clear minority of lines. Never go back to
  `worstaudio` or transcription without speech detection.
- **Whisper's own segments are too coarse** (whole conversations as one block, sometimes without
  punctuation). Fix: `-ml 1 -sow` word timing + an English style prompt, then `wordsToSentences`.
- **Silent cap of 10 clips.** The old code silently lowered any request to 10. Now up to 200.
- **Titles from invented text** ("Repetitive Mantra"). Root cause above; titles now come only
  from cleaned speech or the picture.
- **Transcript lines glued together** (`cur.t` vs `cur.start` typo) — the AI lost all timestamps.
  Caught by a test.
- **Folder name cut one word short** whenever a forbidden character was removed; and names were
  capped at 80 characters. Now the whole video title is used (≤ 120 characters).
- **A test once ran against the real jobs folder** because an app file was imported before the
  paths were redirected. Rule for tests: no app import on top — set `CLIPFACTORY_*` env vars first,
  then `await import(...)`, and assert the private paths before calling anything.
- `ffmpeg -vf scale=-2:min(1080\,ih)` fails (commas split filter chains) — probe the height instead.
- Always pass `-y` to ffmpeg: without it ffmpeg can wait forever on "overwrite?".
- `-to` before `-i` works together with `-ss` as input options (verified: exact lengths).

## Quick diagnostics
- Is it up? `curl -s localhost:4788/api/state` (shows keys present, Whisper, data dir, current job)
- Jobs on disk: `ls "/Users/mac/clipfactory"`; a job's story: `<job>/job info/log.txt`
- Tests: `cd ~/Jarvis/clipfactory && node --test tests/`
- Smoke test (19-s video with speech, ~40 s):
  `curl -s -X POST localhost:4788/api/job -H 'Content-Type: application/json' -d '{"url":"https://www.youtube.com/watch?v=jNQXAC9IVRw","clipsWanted":1,"minLen":5,"maxLen":15,"keepVideo":false}'`
- Practice without touching the real jobs folder:
  `CLIPFACTORY_PORT=4799 CLIPFACTORY_DATA_DIR=/tmp/cf-jobs CLIPFACTORY_WORK_DIR=/tmp/cf-work node server.mjs`
- The in-app browser's screenshot times out on this app; headless Chrome works:
  `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --window-size=1280,1150 --screenshot=/tmp/ui.png http://localhost:4788/`

## Not done / open
- **Windows build** (`~/Desktop/ClipFactory-Windows.zip`) still contains the OLD engine of
  2026-11-19 (no job folders, no keyword titles, 10-clip cap). Rebuild needs: bundling Whisper
  for Windows or accepting Groq limits, and a Z.AI key box (already in the new UI).
- Live-stream recording mode, burned-in captions, 9:16 crop: not built.
- Off-Mac copy of this repo: none (local git only; branch `work/v1.3-engine`, no remote).
- `work/20261119161606` still holds a 3.4 GB partial download of an old test (safe to delete, owner's call).

## Change rules
- Keep files small and single-purpose; zero npm dependencies.
- After any change: `node --test tests/` must stay green; then restart the server and run the smoke
  test or a practice job on the private server; show the output.
- Local commits on the working branch, by file path. Never print keys. Owner is non-technical:
  simple English on screen, no manual terminal steps.
- New working parts need automatic tests, including failure cases.

## History
- 2026-11-19 v1–v1.2.1 — first engine (Groq only), local file import, Windows bundle.
- 2026-11-19 v1.3 — Z.AI for the AI, local Whisper, fault-tolerant cutting, full-download fallback.
- 2026-11-25 v2 — numbered job folders in `/Users/mac/clipfactory`, keyword titles as file names,
  upload packs, honest clip counts (no cap), clean transcripts, picture look-up, 84 tests.
