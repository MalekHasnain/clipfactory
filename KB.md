# ClipFactory — Knowledge Base for AI Agents

> Purpose: any AI agent (ZCode, Claude, …) working in this folder should read THIS file first.
> It describes how the app really works, as checked against the code on **2026-11-25** (v2.2).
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
| Tests | `tests/` — `node --test tests/` → 187 tests: 184 always, 3 only with `CLIPFACTORY_E2E=1` |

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
    job info/old titles/<n>/     only when titles were changed with a script (old text packs kept)
    job info/proposed titles.json  only after a dry run of scripts/retitle-job.mjs (what --apply will apply)
    clips - blurred background/  the same clips in the second vertical style (jobs 001–006 have it; made with scripts/recut-job-clips.mjs)
  failed jobs log.txt                     appended when a job fails
```

## Architecture (zero npm dependencies — Node 20+)
| File | Job |
|---|---|
| `server.mjs` | HTTP server on 127.0.0.1:4788. Serves the page and the JSON API. Runs `recoverAfterRestart()` inside the listen callback. |
| `lib/config.mjs` | Paths and key storage. `CLIPFACTORY_DATA_DIR`, `_WORK_DIR`, `_CACHE_DIR`, `_ENV_FILE`, `_PORT` env vars redirect them (used by tests). `models/` cannot be redirected. |
| `lib/jobRunner.mjs` | Checks a job request, keeps the one current job, runs the steps. For tests a stand-in AI and speech-to-text can be passed in: `startJob(opts, { llm, transcribe })`. |
| `lib/jobSource.mjs` | Steps 1–4: video facts → job folder → the video → the transcript. |
| `lib/makeClips.mjs` | Step 5: moments → keywords → titles → clips → upload packs. |
| `lib/jobEnd.mjs` | After a job: record, keep/remove the folder. At the next start: interrupted jobs, leftovers. |
| `lib/video.mjs` | yt-dlp / ffmpeg / ffprobe: facts, downloads, cutting into the clip format, frames. |
| `lib/transcribe.mjs` | Speech-to-text (local Whisper, Groq as fallback) and all transcript cleaning. |
| `lib/transcriptStore.mjs` | Saved transcripts (a video is never transcribed twice). |
| `lib/moments.mjs` | AI moment-finding; honours the asked clip count. |
| `lib/titles.mjs` | Pure title rules: one title shape, length, keyword first, file name, unique names, tags, hashtags, shouting vs acronyms. |
| `lib/acronyms.mjs` | The list of words that keep their capitals (acronyms, brands, Roman numerals). |
| `lib/keywords.mjs` | Main keyword + focus keywords of a video (AI, with plain fallbacks). |
| `lib/titleWriter.mjs` | Asks the AI for titles/hook titles/descriptions/tags and checks every answer against the rules; asks once more when an answer is unusable. |
| `lib/packs.mjs` | The text pack per clip and the CSV. |
| `lib/llm.mjs` | Z.AI first, Groq fallback; patient retries; picture descriptions. Addresses and wait times can be redirected for tests (`CLIPFACTORY_ZAI_BASE`, `_GROQ_BASE`, `_AI_WAIT_MS`). |
| `lib/vision.mjs` | Looks at frames of quiet clips. |
| `lib/subtitleLines.mjs` | Pure: what the text reader saw in each picture → the dialogue lines of a clip (place, time, changes together). |
| `lib/subtitles.mjs` | Builds and runs the text reader, takes two pictures a second from each clip, returns the subtitle lines. |
| `tools/ocr-text.swift` → `bin/ocr-text` | Reads the text of pictures with the Mac's Vision framework. Built once by the app with `swiftc`; `bin/` is not in git. |
| `lib/clips.mjs` | Pure clip rules: sentence-edge cuts, min/max length, overlaps, shortfall text, quiet minutes. |
| `lib/storage.mjs` | Job folders: numbering, safe names, listing, finding a saved video that is good enough. |
| `lib/tools.mjs` | Running outside programs, time helpers, clean shutdown. |
| `public/index.html` | The whole screen (plain HTML/JS, polls `/api/state` every 1.5 s). |
| `scripts/keep-old-clips.mjs` | Moves the clips of an old-layout job into the new job folder. |
| `scripts/refit-job-titles.mjs` | Brings an existing job's titles/file names in line with the current title rules (no AI). |
| `scripts/retitle-job.mjs` | Asks the AI again for the titles of some or all clips of an existing job (`--only 3,9`, `--facts "<checked facts>"`, `--dry-run` saves a proposal, `--apply` applies exactly it). |
| `scripts/job-titles.mjs` | Shared by the two title scripts: reads the job, applies new titles safely (checks first; the plan with old and new names goes to disk first; two repeatable steps; old text packs put away before new ones are written; an interrupted run is finished by the next start). Not a program. |
| `scripts/recut-job-clips.mjs` | Re-cuts an existing job's clips into another clip format (old clips archived). |
| `scripts/read-subtitles-job.mjs` | Reads the on-screen subtitles of an existing job's clips and keeps them with the clips (record and text packs). |

## API (all JSON)
- `GET /api/state` → `{ hasKey, hasZai, hasGroq, whisper, dataDir, job }`
- `GET /api/jobs` → `{ jobs: [{ number, folder, title, clips, status, created, hasDownload, … }] }` — `created` = the job's start time from its record
- `GET /api/localfiles` → newest videos in ~/Movies, ~/Movies/OBS, ~/Videos, ~/Downloads, ~/Desktop
- `POST /api/job` — YouTube: `{ url, clipsWanted, minLen, maxLen, quality?, layout?, keepVideo?, vision?, language?, useCookies? }`;
  local file: `{ localPath, topic?, …same settings }`. One job at a time (that guard comes before every other check).
  `layout` = `blur` (default) | `fill` | `landscape`; `quality` = 720 (default) | 1080 | 1440 | 2160 | 480 (only YouTube videos are downloaded — a local file is used as it is).
- `POST /api/key` `{ key }` — a Groq key (`gsk_…`) or a Z.AI key; the other key is kept.
- `POST /api/open` `{}` or `{ number }` — opens the jobs folder or one job folder; nothing else can be opened.

Safety rules in the server: answers only on `localhost`/`127.0.0.1` (Host header checked), refuses
requests sent from other websites (Origin header checked), accepts only JSON posts, binds to
`127.0.0.1` so other devices on the network cannot reach it.

## How a job runs (the rules that matter)
1. **Info** — `yt-dlp -J` (title, length, description, tags, video id, and the tallest copy YouTube
   has: `bestHeight`) or `ffprobe` for a file. A live stream is refused (wait for the VOD).
   The number of clips is capped at `floor(length / minLen)`.
2. **Job folder** — next free number + full video title (up to 120 characters; forbidden name characters swapped).
3. **Video** — local file as it is. YouTube: the full video is downloaded once, up to the chosen
   quality, into `downloads/` and kept (up to 1080p ordinary H.264 MP4 when YouTube has it; above
   that AV1/VP9). An earlier job's copy of the same video id is reused (hard-linked, no second
   download) **only when it is at least as tall as the best copy YouTube has up to the chosen
   quality**: a 720p copy is not reused for a 1080p request; when the video itself exists only in
   720p, the 720p copy is the best there is and nothing is downloaded again. A saved copy that
   cannot be read any more is named in the log and ignored. The job record is
   saved again as soon as the download is in place. With `keepVideo: false` only the audio is
   downloaded and each clip is downloaded as a piece (then there is also no picture look-up; the log says so).
4. **Transcript** — reused when a saved transcript exists that was made with the same asked
   language (an old save without the `engine` mark, an empty one, or one in another language is not
   trusted). Otherwise: best audio track → 25-min chunks → local `whisper-cli` (word timing
   `-ml 1 -sow`, Silero speech detection when the model file exists, English style prompt when the
   language is English, detected once per video) → words joined into sentences (sentence marks of
   Latin scripts, Urdu, Arabic, Hindi and Chinese/Japanese end a sentence) → cleaning.
   Without Whisper: Groq `whisper-large-v3-turbo`. An empty result is never saved.
5. **Moments** — the transcript is split into parts (≤ 15 000 characters each, and at least one
   part per 8 clips wanted); each part is asked for candidates; up to 4 rounds, stopping at the
   first round that adds nothing; a final choosing step picks the best. A candidate needs at least
   3 spoken words where it starts, is snapped to sentence edges and must respect min/max seconds.
   Parts with fewer than 40 words are skipped when the whole transcript has 200+ words.
   Fewer clips than asked → `job.notice` says why — truthfully: "the AI service did not answer for
   N of M parts … not fully searched — start the job again" (when that is the case) or "could not
   find more separate moments with speech", plus "X of Y minutes of this video have almost no
   speech" when minutes with fewer than 5 spoken words exist.
6. **Keywords** — one AI call from the video title/description/tags. For a local file: the owner's
   `topic`, else the start of the transcript. Fallback: first words of the title; a file name that
   is only a date or "recording" gives no main keyword (nothing meaningless is forced into titles).
   Capitals are judged from the text: in a normal-case title a word in capitals is there on purpose
   (`POV`, `VI`, `BMW`, `NPCs` keep it); in a shouted title (most words in capitals) the other
   capitals are calmed (`ALL 15 ENDINGS` → `all 15 endings`).
7. **On-screen subtitles, then titles** — before the titles the app reads the text written in the
   picture of every clip (many game videos carry their own subtitles). Two pictures a second from
   the lower 45 % of the clip, read by `bin/ocr-text` (built once from `tools/ocr-text.swift`; a
   Mac and the Swift compiler are needed, otherwise the step is skipped with a log line). It
   runs only when "Look at the picture" is ticked (the same switch as the quiet-clip pictures)
   and the full video is on this disk; otherwise the log says why it was skipped.
   `lib/subtitleLines.mjs` keeps only the dialogue: text at the bottom centre, real words, no
   sign in capitals, no channel banner, nothing that stands still, nothing that changes on its
   own (the game's task texts, a watermark). The lines with their times are the exact words for
   the title writer (trusted over the heard text), and are kept in the record (`subtitles`) and
   the text pack. A video that shows no subtitles in its first three clips is not read further
   (the log says so; clips that could not be read are counted separately).
   No cost (local); about 2–7 s per clip; the first reading after a restart can take a minute.
   Then the titles: up to 8 clips per AI call, using each clip's on-screen subtitles, its
   transcript excerpt and — for clips with fewer than 30 spoken words — a picture description
   (needs a Z.AI key and a saved or local video; two frames when fewer than 8 words). Rules
   checked in code: an AI-written title is
   20–60 characters; the shape `<main keyword> - <what happens>`; **the title is exactly the file
   name** (so a title never holds `? " : / \ * < > |` or a final full stop — hook titles may); up
   to 4 hook titles (5 are asked; each contains the keyword, not necessarily first; unique across
   the job); the main keyword is always first among the tags; titles and file names are unique.
   No answer, or a mostly unusable answer → the same clips are asked once more. What is still
   unusable gets a **plain title** built from the clip's own words — the on-screen subtitles, else
   what was said, else what the picture shows — when that has at least 6 words and never ends in a
   hanging small word such as "and". A clip with neither gets `<keyword> - Moment <n>` and a "NO AUTOMATIC TITLE" note in
   its pack; a plain title gets a "the AI wrote no usable title" note. The record keeps `fallback`
   and `untitled` for every clip, and the log ends with a NOTE that counts them.
8. **Clips** — re-encoded with libx264 veryfast CRF 20, AAC 128k, source frame rate kept.
   Default format `blur` (the owner's choice of 2026-11-25): the whole picture sharp in the
   middle over a blurred copy of itself, 1080×1920. `fill`: the middle of the picture zoomed to
   1080×1920 (the whole phone screen).
   `landscape`: the original picture, at most `quality` lines tall (a portrait video: by its width).
   A zoomed clip from a 720p/1080p video has to be enlarged, so it looks soft — the log says so,
   and whether a sharper copy of this video exists at all.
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
- Jobs 002–006 (9–23 min videos, 720p, 5–9 clips): 2.5–5 minutes per job; download 81–277 MB.
- libx264 veryfast beat VideoToolbox in a 30-s test (1.8 s vs 2.7–3.4 s).
- Z.AI: `glm-4.6` for text (JSON mode, thinking off), `glm-4.6v` for pictures (~10 s per call).
  `glm-5.3` exists on the key but cannot switch thinking off (HTTP 400) — not used.

## Known behaviours (by design, not bugs)
- "You asked for N clips — M were made." — either the AI service did not answer for some parts
  (start again) or the video has no more separate moments with speech.
- **Videos without commentary** (gameplay): the transcript holds only game dialogue. Job 001's
  video has 16.9 minutes of speech in 72.7 minutes; 25 clips of 20–60 s with speech is close to
  its ceiling (using every second of speech gives roughly 18–26). Job 004 (9:21) has 74 spoken
  words, all in its first 3½ minutes → 5 clips. Quiet clips get their title from the picture.
  For 40 clips from such a video the app would need to judge action on screen — not built.
- **Zoomed vertical clips look soft from 720p/1080p video** (the picture is enlarged). The blurred
  background style stays sharp at any quality. Owner's choices (2026-11-25): 720p downloads are
  fine, and blurred background is the default format.
- **On-screen subtitles are read, not heard.** The speech-to-text mishears game dialogue (job 002
  clip 9: the subtitle "Look what the law chased in…" was heard as "Put the law, Chase, did").
  Since 2026-11-25 the app reads the subtitles from the picture (step 7). Measured on the owner's
  jobs: 58 of 63 clips carry dialogue subtitles (all but job 004, which has none — only a channel
  banner). Comparing titles with the exact lines found 4 unsupported titles in 63 (repaired).
  Noise that can remain: a word the reader misreads ("Cellerica"), a task text that changes as
  often as the dialogue, one line shown twice with a letter's difference.
- **A person's checked facts** (something the reader cannot see) can be given to the title writer
  and are kept with the clip:
- **Moment finding still uses the heard transcript.** Only the titles use the on-screen
  subtitles; choosing moments from them would mean reading every second of the video (not built).
  `node scripts/retitle-job.mjs "<job folder>" --only 9 --facts "<what is really said and seen>"`
- Groq free tier (only used when Whisper is not installed): ~7 200 audio-seconds per hour and
  8 000 tokens per minute — waited out, so long videos are slow there.
- Closing the app while a job runs stops its downloads. At the next start the interrupted job is
  marked; it is kept when it holds clips or the downloaded video (the record is pointed at that
  video, so nothing is downloaded twice).
- A job number is reused after a failed job's empty folder was removed (the next number is always
  one more than the highest folder that exists).

## Battle scars (fixed — keep fixed)
- **Every new job failed with `deps is not defined`** (2026-11-25). A parameter added for tests
  was read in a function that never received it. All tests were green because the job flow ran
  only in the opt-in real-AI test. Fix: `tests/job.test.mjs` runs a WHOLE job offline on every
  test run (stand-in AI + stand-in speech-to-text, real everything else).
- **Title ≠ file name.** A title ending in `?` lost the sign in the file name only. Now the title
  never holds what a file name cannot hold.
- **"GTA vi gameplay".** Capitals that no acronym list explained were calmed. Now shouting is
  judged from the text itself.
- **"Put the Law, Chase, Did"** — one unreadable AI answer decided a title, and no retry existed.
  Now: one retry, plain titles need 6+ words, and the log says exactly what happened.
- **Re-cut `--into clips`** would silently overwrite the real clips; `--into` takes one plain new
  folder name only (not a job folder, not a path, not a folder that already holds another format).
- **Landscape format from a portrait (phone) video** failed on every clip: the filter lacked `scale=`.
- **A phone video stored sideways** was measured as wide (ffprobe reports the stored size), so
  the landscape format made a 406×720 clip. `probeFile` now reads the turn note.
- **Half-changed jobs.** The title script renamed clip 1 and then stopped at a missing clip 2.
  Now every check runs before the first rename, renames go in two steps (names that swap cannot
  overwrite each other), and old text packs are kept in `job info/old titles/<n>/`.
- **A new text pack overwrote another clip's old pack** (third review): packs were written one
  clip at a time, and a renamed clip can take a later clip's old pack name. Now every old pack
  is put away first, then the new ones are written.
- **An interrupted rename could not be finished** (third review): staged files already carried
  their new names. Now the plan is written to disk before anything moves, each step can be
  repeated, and the next start of either title script finishes the interrupted change.
- **A dry run did not show what a real run would do** (the AI was asked twice): the dry run now
  saves its proposal and `--apply` applies exactly that.
- **Subtitles from the picture — five rounds on the owner's real videos.** (1) A channel banner
  at the bottom centre ("ENJOYING THE VIDEO? — SUBSCRIBE") passed as subtitles → promo pattern,
  fragments, lines that stay longer than 8 s. (2) Signs in capitals and the game's task texts ("Get
  in the car") sit at the bottom centre too → capitals dropped, text below the dialogue dropped.
  (3) A watermark read in every picture ("BEN-GUN", job 001) became the "baseline" and hid the
  real dialogue under it → only a real dialogue line may decide where subtitles sit; a place
  whose short text changes on its own is noise. (4) "Nothing shown before and after" counted as
  a change → second subtitle lines were lost; caught by a test. (5) The JavaScript bridge to the
  Vision framework (`osascript`) failed on repeated calls → a 44-line Swift helper built once
  with `swiftc`; this Mac's ffmpeg has no `drawtext`, so the tests draw their subtitles with CoreText.
  (6) A plain title built from the stored subtitle lines began with the clip's time ("… - 00 05
  Look What The Law Chased") — fifth review; the times are stripped before a title is built.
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
  paths were redirected. Rule for tests: any test that calls something which uses the app's
  default folders (jobs, work, cache, key file) must set the `CLIPFACTORY_*` env vars first
  (`_DATA_DIR`, `_WORK_DIR`, `_CACHE_DIR`, `_ENV_FILE`), then `await import(...)`, and assert the
  private paths before calling anything. Test files that only import pure functions or always
  pass explicit private paths (recut, keepOldClips, refitTitles, retitle, server) may import on
  top — they never touch the default folders; keep it that way.
- **A test deadlocked** when it started a script with `execFileSync` while its own stand-in AI
  server lived in the same process (a blocked process cannot answer). Start such runs with async `execFile`.
- `ffmpeg -vf scale=-2:min(1080\,ih)` fails (commas split filter chains) — probe the height instead.
- Always pass `-y` to ffmpeg: without it ffmpeg can wait forever on "overwrite?".

## Quick diagnostics
- Is it up? `curl -s localhost:4788/api/state` (keys present, Whisper, data dir, current job)
- Jobs on disk: `ls "/Users/mac/clipfactory"`; a job's story: `<job>/job info/log.txt`
- Tests: `cd ~/Jarvis/clipfactory && node --test tests/` · complete job with the real AI:
  `CLIPFACTORY_E2E=1 node --test tests/e2e.job.test.mjs` (macOS, network, ~1.5 min)
- Smoke test (19-s video with speech, ~40 s):
  `curl -s -X POST localhost:4788/api/job -H 'Content-Type: application/json' -d '{"url":"https://www.youtube.com/watch?v=jNQXAC9IVRw","clipsWanted":1,"minLen":5,"maxLen":15,"keepVideo":false}'`
- Practice without touching the real jobs folder, temp files or transcript cache:
  `CLIPFACTORY_PORT=4799 CLIPFACTORY_DATA_DIR=/tmp/cf-jobs CLIPFACTORY_WORK_DIR=/tmp/cf-work CLIPFACTORY_CACHE_DIR=/tmp/cf-cache node server.mjs`
- Re-cut an old job's wide clips into vertical Shorts (old clips are archived):
  `node scripts/recut-job-clips.mjs "<job folder>" --layout fill` (or `blur`, with `--into "<sub-folder>"` for a second set)
- Ask the AI again for the title of a bad clip — dry run first, then apply exactly what was shown:
  `node scripts/retitle-job.mjs "<job folder>" --only 3 --dry-run` → read the proposal → `node scripts/retitle-job.mjs "<job folder>" --apply`
  (all clips: no `--only`; add `--facts "<checked facts>"` for one clip when the transcript misheard what is on screen)
- Read the on-screen subtitles of an existing job's clips and keep them with the clips (prints
  every title next to its exact lines):
  `node scripts/read-subtitles-job.mjs "<job folder>"`
- The in-app browser's screenshot times out on this app; headless Chrome works, but crops pictures
  below ~500 px width — measure overflow with `setViewportSize` + `evaluate` instead.

## Not done / open
- **Windows build** (`~/Desktop/ClipFactory-Windows.zip`) still contains the OLD engine of
  2026-11-19 (no job folders, no keyword titles, 10-clip cap, wide clips). Not rebuilt.
- Not built: live-stream recording mode, burned-in captions, choosing moments by what happens on
  screen, moment finding from on-screen subtitles. On-screen subtitles are read on a Mac only (the
  helper needs the Swift compiler); the Windows build has no text reader.
- Off-Mac copy: private GitHub repository `MalekHasnain/clipfactory` (created with the owner's
  approval on 2026-11-25; branch `work/v1.3-engine`; code, tests and docs only — no keys, no
  videos, no models). Pushing is publishing: ask first.
- `work/20261119161606` still holds a 3.4 GB partial download of an old test (the app removes
  such leftovers 14 days after they were made; ask before removing it by hand).
- yt-dlp prints "n challenge solving failed: Some formats may be missing" — downloads work but
  may be slower; its solver piece is an install (owner's approval needed).
- Jobs 001–006: `clips/` holds the zoomed style (the default of that morning), `clips - blurred
  background/` the same clips in the style that is the default since 2026-11-25 (made with the
  re-cut script, no new download).
- `job info/old titles/<n>/` in jobs 001–006 holds up to six numbered folders of earlier text
  packs (every title repair and every re-reading of the subtitles kept the packs it replaced).
- Phone-shot (vertical) YOUTUBE videos: the download rule caps by height, so a vertical video
  gets a smaller copy than ideal and may be downloaded again for every job (inference from the
  code, not tried live — no vertical test video was found).
- A phone video stored sideways (a "turn 90°" note) is now measured as the picture shown
  (`probeFile` reads the turn note), so every format handles it; measured 2026-11-25: the
  landscape format of a turned 1280×720 file gave 406×720 before, 480×854 at quality 480 now.
- After a title change that was interrupted, the finishing run can leave harmless untidiness in
  `job info/old titles/` (the old packs split over two numbered folders, a copy of a NEW text
  under an old clip's name in the second folder), a doubled log line, or an empty `.renaming`
  in a second-format folder. Nothing is lost (reviewer's crash sweep, 2026-11-25). Cleaner:
  put the old packs away before the first rename.
- A stray file in a second-format folder (`clips - blurred background/`) stops a title change
  half-way and every later start repeats the stop (nothing is lost). To do: check those folders
  before anything moves, and write the record before that loop.
- `scripts/recut-job-clips.mjs` neither finishes nor refuses a job whose title change was
  interrupted. To do: finish it first, like the two title scripts do.
- Not checked: 1080/1440/4K downloads; the look of the page in Safari; the ffprobe fallback
  for an older ffprobe (the Windows bundle may need it).

## Change rules
- Keep files small and single-purpose (largest today: `lib/titles.mjs`, 224 lines; the subtitle reader is split in two files); zero npm dependencies.
- One logical change per commit, by file path — two commits of 2026-11-25 bundled several changes; do not copy that.
- After any change: `node --test tests/` must stay green (read its exit code before committing);
  restart the server; run the smoke test or a practice job on the private server; show the output.
- New working parts need automatic tests, including failure cases. Scripts that move or replace
  files are tried on throwaway folders first.
- Local commits on the working branch, by file path. Never print keys. Owner is non-technical:
  simple English on screen, no manual terminal steps.

## History
- 2026-11-19 v1–v1.3 — first engine (Groq, then Z.AI + local Whisper), local file import, Windows bundle.
- 2026-11-25 v2 — numbered job folders in `/Users/mac/clipfactory`, keyword titles as file names,
  upload packs, honest clip counts (no cap), clean transcripts, picture look-up, fresh review fixed.
- 2026-11-25 v2.1 — **vertical Shorts** (1080×1920 by default, three formats), 720p default download, scripts to re-cut and refit existing jobs.
- 2026-11-25 v2.2 — second review: title = file name in every case, acronyms kept, plain-title
  rules with an honest log, safe re-cut `--into`, landscape for portrait videos, saved video
  reused only when tall enough, truthful soft-picture and fewer-clips notes, script to re-ask bad
  titles (with checked facts), always-on whole-job test.
- 2026-11-25 v2.2 (third review) — title scripts that survive an interruption, text packs in the
  right order, dry run with `--apply`, damaged saved copy ignored, cut-failure test.
- 2026-11-25 v2.3 — on-screen subtitles read from the picture (free, local) and used as the exact
  words for titles; blurred background is the default format; private GitHub backup.
