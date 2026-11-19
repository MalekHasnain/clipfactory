# ClipFactory — Knowledge Base for AI Agents

> Purpose: any AI agent (Claude / ZCode / etc.) opening this folder should read THIS file first
> to understand the app, diagnose issues, and extend it safely. Last updated: 2026-11-19.

## What this app is
A local web app that turns a YouTube link OR a local video file (OBS recording, download)
into short viral-ready MP4 clips. Built for MALIK (non-technical owner) as a free, license-free
replacement for ClipSonic. Owner's rule: never bypass/crack software licenses; this tool is
100% own code + free open tools.

## Architecture (zero npm dependencies — Node 20+ only)
```
ClipFactory/
├── server.mjs            # HTTP server, port 4788, zero deps. Serves UI + JSON API.
├── lib/pipeline.mjs      # The whole engine: info → audio → chunks → Groq STT → LLM moments → cuts
├── public/index.html     # The only UI (vanilla JS, polls /api/job every 1.5s)
├── Start ClipFactory.command  # macOS double-click starter (zsh)
├── Start ClipFactory.bat      # Windows double-click starter (uses bundled bin/)
├── bin/                   # Windows ONLY: yt-dlp.exe, ffmpeg.exe, ffprobe.exe (+ portable node elsewhere)
├── .env                   # GROQ_API_KEY=gsk_…  (chmod 600; NEVER print/log this value)
├── work/                  # per-job temp (auto-deleted after job, even on failure)
├── exports/<id>-<slug>/   # final clips land here (NN-title.mp4)
└── KB.md                  # this file
```

## API endpoints (all JSON)
- `GET  /`` → UI page
- `GET  /api/job` → `{hasKey, job}` — job = current/last job state (phase, log[], clips[], error)
- `GET  /api/localfiles` → `{files:[{path,name,sizeMB,modified}]}` — scans ~/Movies, ~/Movies/OBS, ~/Downloads, ~/Desktop, ~/Videos
- `POST /api/job` `{url, clipsWanted, minLen, maxLen, useCookies}` OR `{localPath, clipsWanted, minLen, maxLen}` → starts job (one at a time)
- `POST /api/key` `{key}` → validates gsk_ format, saves to .env
- `POST /api/open` → opens exports folder in Finder/Explorer

## Pipeline stages (lib/pipeline.mjs)
1. **info** — YouTube: `yt-dlp -J` (title/duration/is_live; live → friendly error, wait for VOD).
   Local: `ffprobe` duration. Local files skip ALL downloads.
2. **audio** — YouTube only: `yt-dlp -f bestaudio[abr<=64]/worstaudio/bestaudio -N 8` (compact audio,
   8 parallel connections; full-quality audio is pointless — we transcode to 24kbps mono opus anyway).
3. **transcribe** — ffmpeg segments audio into 1500s (25-min) opus chunks (~4.5MB, under Groq's 25MB
   limit) → Groq `whisper-large-v3-turbo`, verbose_json segments, offsets fixed per chunk.
4. **moments** — Groq `openai/gpt-oss-120b` (JSON mode). Transcript ≤45k chars → single call.
   Larger → windowed shortlist (40k-char windows) + final ranking call (for multi-hour videos).
   Validation: clamp bounds, min length, score-sort, overlap-drop.
5. **clips** — YouTube: `yt-dlp --download-sections *S-E --force-keyframes-at-cuts` (downloads ONLY
   the needed seconds). Local: `ffmpeg -ss S -to E` re-encode (frame-accurate, capped 1080p).

## Known behaviors (NOT bugs)
- **Groq 429 pacing:** free tier ≈ 7,200 audio-seconds/hour. On 429 the pipeline logs
  "waiting 5 min, then continuing automatically" and retries up to 12× (≈1 hour of patience).
  Videos ≤2h usually pass without any wait. This is the price of FREE; the alternative is
  local whisper.cpp (owner hasn't approved that install yet — ask if speed becomes critical).
- **"This is a LIVE stream"** error = by design. Wait for the stream to end, paste the VOD link.
  (A live-record mode is a planned feature, not built.)
- **yt-dlp age/bot checks** → user ticks "Use Chrome cookies" (adds --cookies-from-browser chrome).
- **yt-dlp version warning** on stderr is harmless (info: 2026.06.09 installed via pip on the Mac).

## Battle scars (fixed 2026-11-19 — keep these fixed)
- **Groq 413 on moment-picking:** single LLM calls must stay ≤ ~28k transcript chars
  (WINDOW_CHARS). A 2h51m dense transcript at ~45k crashed with HTTP 413. Windowed
  shortlist+rank path handles anything bigger.
- **Transcript cache (.cache/<sha1-of-source>.json):** saved immediately after transcription,
  BEFORE any risky step. Re-runs of the same URL/file skip transcription entirely. Never
  remove this — a failed job used to throw away 80+ minutes of paced transcription.
- **ffmpeg filter commas:** `-vf scale=-2:min(1080,ih)` FAILS ("Filter not found") — commas
  split filter chains even inside parens. We probe height via ffprobe and use plain
  `scale=-2:1080` only when source is taller than 1080.
- **Groq error bodies are JSON** — parse error.message (groqErrText), don't grep "ERROR:".

## Quick diagnostics (run from this folder)
- Server up? `curl -s localhost:4788/api/job` (hasKey must be true)
- Server logs: whatever terminal/agent shell started `node server.mjs`
- Restart (mac): kill node process, then run `node server.mjs` (or the .command)
- Test pipeline without UI: `curl -s -X POST localhost:4788/api/job -H 'Content-Type: application/json' -d '{"url":"https://www.youtube.com/watch?v=jNQXAC9IVRw","clipsWanted":1,"minLen":8,"maxLen":15}'`
  (that's "Me at the zoo", 19s, has speech — the standard smoke test)
- Tools present? macOS: `command -v yt-dlp ffmpeg ffprobe`. Windows: check bin/.

## Windows variant
Same code, platform-guarded: tools resolve from `bin/*.exe` (see resolveTool in pipeline.mjs),
exports open via `explorer`. Bundles portable Node v22 + yt-dlp.exe + ffmpeg (gyan essentials).
Built/zip'd from `~/Jarvis/clipfactory-windows/` on the Mac; owner copies the zip to his
Windows laptop and double-clicks `Start ClipFactory.bat`. First run: paste Groq key in the UI.
SmartScreen may warn on the bundled exes (unsigned) → "More info → Run anyway".

## Change rules (owner's global build rules apply)
- Keep files small and single-purpose; zero npm dependencies by design.
- After ANY change: restart server, run the smoke test above, show output (proof).
- Small commits, conventional messages. Never print the Groq key. Never touch unrelated work.
- Owner is non-technical: UI text stays simple English, no jargon, no manual terminal steps.

## Version history
- e50f9f3 v1 — YouTube link → clips (proven on "Me at the zoo")
- 993bb78 v1.1 — long-video efficiency (compact audio 11.5min→97s, 25-min chunks, 429 auto-pacing,
  windowed AI) — proven pacing live on a 2h51m stream VOD
- 005c151 v1.2 — local file import (OBS/downloads) + KB.md + Windows build
- v1.2.1 — battle fixes: 28k window threshold (413), transcript cache + resume, real Groq
  error messages, ffmpeg height-probe cut, work dir kept on failure. Both modes re-proven
  (local: zoo clip 1s total; YouTube: zoo video 12s total)
