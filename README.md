# ClipFactory 🎬

Your own clip maker. Give it a YouTube link or a saved video → it finds the best moments, cuts
the clips, and names every clip file with a search-keyword title. No licence, no activation.

## Start it
Double-click **Start ClipFactory.command**. Your browser opens http://localhost:4788.
Leave that Terminal window open while you work; close it to stop the app.

## Use it
1. Paste a YouTube link — or switch to **Local video file** and pick a recording.
   For a recording, type the **main keyword** (e.g. `GTA 6 gameplay`) — recording names are often only a date.
2. Choose how many clips and the min/max seconds. Click **🎬 Make my clips**.
3. When it is done, click **📂 Open this job's folder**.

## Where everything is saved
`/Users/mac/clipfactory/` — one numbered folder per video, named after the video's title:

```
001 - GTA 6 - ALL 15 ENDINGS …/
  clips/          the shorts — the file name is the title
  upload pack/    for every clip: 4 more hook titles, a description and tags
                  (+ ALL CLIPS.txt and upload pack.csv with everything in one place)
  transcripts/    what is said in the video, with times
  downloads/      the full video (so re-cutting later needs no new download)
  job info/       the settings that were used and the step-by-step log
```

## Good to know
- **The file name is the title.** It always starts with the video's main keyword
  (taken from the video's own title) and stays under 60 characters, because phones cut longer titles.
- **If you get fewer clips than you asked for, the app tells you why** — for example the video is
  too short for that many, or the AI could not find more separate moments where people really talk.
- **Gameplay without commentary:** the app can only judge moments where someone speaks. Quiet
  clips are "looked at" (a picture description) so their titles still fit what is on screen.
- The same video again? The saved video and transcript are reused — no new download.
- The app answers only on this Mac (not from your phone or another computer).

## For AI agents
Read `KB.md` in this folder first. Tests: `node --test tests/`.

Made for MALIK. Started 2026-11-19; job folders, keyword titles and honest clip counts added 2026-11-25.
