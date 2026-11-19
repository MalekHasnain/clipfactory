# ClipFactory 🎬

Your own YouTube clip maker — built from free, open tools (yt-dlp + Groq free tier + ffmpeg).
No license, no activation, no developer. 100% yours.

## What it does
**YouTube tab:** paste a link → downloads audio → transcribes with AI (Groq Whisper) →
AI picks the most viral-worthy moments → cuts MP4 clips into `exports/`.

**Local file tab:** pick an OBS recording or a downloaded video (scans Movies, Downloads,
Desktop) → same AI pipeline, no download step.

Best for: turning long stream VODs / videos into Shorts & TikTok clips.

## How to start it
Double-click **Start ClipFactory.command** (first time: right-click → Open → Open).
Your browser opens http://localhost:4788 automatically.

## One-time setup
Paste your free Groq API key in the app (Step 1 box). Get one at https://console.groq.com/keys
(sign in with Google → "Create API Key" → copy). The key is stored locally in `.env` only.

## Where clips go
`exports/<date>-<video-name>/` inside this folder. Click "Open exports folder" in the app.

## Tips
- Works with live streams only AFTER they end (use the VOD link).
- If a download fails, tick "Use Chrome cookies" and try again.
- Groq free tier has daily limits — for heavy days, clips queue fine one video at a time.
- To stop: close the Terminal window that opened, or reboot — nothing runs hidden.

Made for MALIK, 2026-11-19. Fix/update requests: just ask ZCode.
