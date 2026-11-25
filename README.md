# ClipFactory 🎬

Your own Shorts maker. Give it a YouTube link or a saved video → it finds the best moments,
cuts them as **vertical Shorts (1080×1920)** and names every clip file with a search-keyword
title. No licence, no activation.

## Start it
Double-click **Start ClipFactory.command**. Your browser opens http://localhost:4788.
Leave that Terminal window open while you work; close it to stop the app.

## Use it
1. Paste a YouTube link — or switch to **Local video file** and pick a recording.
   For a recording, type the **main keyword** (e.g. `GTA 6 gameplay`) — recording names are often only a date.
2. Choose the **Clip format**:
   - **Vertical Short — zoomed to fill the phone screen** (default): the whole screen is video.
     It shows the middle of the picture, so people standing at the side are cut off, and from a
     720p/1080p video it looks a little soft.
   - **Vertical Short — blurred background**: the whole picture stays sharp in the middle, with a
     blurred copy of it above and below. Nothing is cut off and it stays sharp at any quality.
   - **Landscape**: wide like the original (this is **not** a Short).
3. Choose **Video quality** (720p is the default), how many clips and the min/max seconds.
   Click **🎬 Make my clips**.
4. When it is done, click **📂 Open this job's folder**.

## Where everything is saved
`/Users/mac/clipfactory/` — one numbered folder per video, named after the video's title:

```
001 - GTA 6 - ALL 15 ENDINGS …/
  clips/          the Shorts (vertical) — the file name is the title
  upload pack/    for every clip: up to 4 more hook titles, a description and tags
                  (+ ALL CLIPS.txt and upload pack.csv with everything in one place)
  transcripts/    what is said in the video, with times
  downloads/      the full video (so re-cutting later needs no new download)
  job info/       the settings that were used and the step-by-step log
```

## Good to know
- **The file name is the title.** It has the shape `Main Keyword - What happens in the clip`,
  it is 20–60 characters long, and the keyword always comes first (phones cut longer titles).
- **If you get fewer clips than you asked for, the app tells you the real reason** — for example
  the video is too short for that many, the AI could not find more separate moments where people
  really talk, or the AI service did not answer for some parts (then: start the job again).
- **Gameplay without commentary:** the app can only judge moments where someone speaks. Quiet
  clips are "looked at" (a picture description) so their titles still fit what is on screen.
  The same video again? The saved video and transcript are reused — no new download.
- The app answers only on this Mac (not from your phone or another computer).

## Fixing an older job
- Wide clips → vertical Shorts: `node scripts/recut-job-clips.mjs "<job folder>" --layout fill`
  (old clips are archived inside the job, under `job info/replaced clips/`).
  A second style beside the first: add `--layout blur --into "clips - blurred background"`.
- Titles in the current shape: `node scripts/refit-job-titles.mjs "<job folder>"`.

## For AI agents
Read `KB.md` in this folder first. Tests: `node --test tests/`.

Made for MALIK. Started 2026-11-19; job folders, keyword titles and honest clip counts added
2026-11-25; vertical Shorts the same day.
