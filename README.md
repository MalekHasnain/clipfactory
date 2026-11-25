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
   - **Vertical Short — blurred background** (default): the whole picture stays sharp in the
     middle, with a blurred copy of it above and below. Nothing is cut off and it stays sharp at
     any quality.
   - **Vertical Short — zoomed to fill the phone screen**: the whole screen is video. It shows the
     middle of the picture, so people standing at the side are cut off, and from a 720p/1080p
     video it looks a little soft.
   - **Landscape**: wide like the original (this is **not** a Short).
3. Choose how many clips and the min/max seconds. For a YouTube link also choose **Video quality**
   (720p is the default). Click **🎬 Make my clips**.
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
- **The file name is the title** — always exactly the same text. It has the shape
  `Main Keyword - What happens in the clip`: an AI-written title is 20–60 characters long with the
  keyword first (phones cut longer titles); the extra hook titles contain the keyword too.
  A recording with no keyword gets no `Keyword - ` part; a clip the AI could not name is called `Moment n`.
- **A title the AI could not write is marked in the clip's text file** — either it is built from
  the clip's own words (check it), or it is called `Moment n` (give it your own title).
- **If you get fewer clips than you asked for, the app tells you the real reason** — for example
  the video is too short for that many, the AI could not find more separate moments where people
  really talk, or the AI service did not answer for some parts (then: start the job again).
- **Gameplay without commentary:** the app can only judge moments where someone speaks, and the
  message says how many minutes of the video have almost no speech. Quiet clips are "looked at"
  (a picture description) so their titles still fit what is on screen.
- **The same video again?** The saved video and transcript are reused — no new download (unless
  you ask for a sharper copy than the one that was saved).
- **On-screen subtitles are read.** If a video has its own subtitles, the app reads them from the
  picture (on this Mac, free) and writes the titles from those exact words. You find them in the
  text file of each clip under "On-screen subtitles".
- The app answers only on this Mac (not from your phone or another computer).

## Fixing an older job
- Wide clips → vertical Shorts: `node scripts/recut-job-clips.mjs "<job folder>" --layout fill`
  (old clips are archived inside the job, under `job info/replaced clips/`).
  A second style beside the first: add `--layout blur --into "clips - blurred background"`.
- Titles in the current shape: `node scripts/refit-job-titles.mjs "<job folder>"`.
- Read the on-screen subtitles of an existing job's clips (kept with each clip):
  `node scripts/read-subtitles-job.mjs "<job folder>"`.
- A wrong or plain title, asked again from the AI: `node scripts/retitle-job.mjs "<job folder>" --only 3 --dry-run`
  shows the new title and renames nothing; `node scripts/retitle-job.mjs "<job folder>" --apply` then applies
  exactly that title. Old text files are kept under `job info/old titles/`.

## For AI agents
Read `KB.md` in this folder first. Tests: `node --test tests/`.

Made for MALIK. Started 2026-11-19; job folders, keyword titles and honest clip counts added
2026-11-25; vertical Shorts, on-screen subtitle reading and the review fixes the same day.
