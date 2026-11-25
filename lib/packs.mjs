// The text pack that goes with every clip: title, more hook titles, description, tags,
// hashtags and the facts the title was built from.
import { fmtTime } from './tools.mjs';
import { tidy } from './titles.mjs';

export function packText(item, clip, videoTitle) {
  const said = clip.text ?? clip.said;
  return [
    item.untitled
      ? 'NO AUTOMATIC TITLE — this clip has too little clear speech and no picture description to write a title from. Give it your own title before uploading.'
      : 'TITLE (the video file has this same name — paste it as the YouTube title)',
    item.title,
    item.fallback && !item.untitled ? 'NOTE: the AI wrote no usable title for this clip — this is the clip\'s own words. Check it before uploading.' : null,
    '',
    'MORE HOOK TITLES (other options to test)',
    item.altTitles.map((t, i) => `${i + 1}. ${t}`).join('\n') || '(none)',
    '',
    'DESCRIPTION',
    item.description,
    '',
    'TAGS (paste into the YouTube tags box — kept under 500 characters)',
    item.tags.join(', ') || '(none)',
    '',
    'HASHTAGS (no spaces inside — the first three show above the title)',
    item.hashtags.join(' ') || '(none)',
    '',
    'CLIP FACTS',
    `Source video: ${videoTitle}`,
    `Time in the source video: ${fmtTime(clip.start)} - ${fmtTime(clip.end)}`,
    said ? `What is said: "${tidy(said).slice(0, 500)}"` : 'What is said: (no clear speech in this clip)',
    clip.visual ? `What the picture shows: ${clip.visual}` : null,
    clip.subtitles ? `On-screen subtitles (read from the picture — the exact words):\n${clip.subtitles}` : null,
    clip.reason ? `Why the AI picked this moment: ${clip.reason}` : null,
    '',
  ].filter((l) => l !== null).join('\n');
}

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
// One row per clip, for upload tools that read a CSV.
export function packCsv(rows) {
  const head = ['file', 'title', 'alt titles', 'description', 'tags', 'hashtags', 'start', 'end', 'source video'];
  const lines = rows.map((r) => [r.file, r.title, r.altTitles.join(' | '), r.description, r.tags.join(', '), r.hashtags.join(' '), fmtTime(r.start), fmtTime(r.end), r.videoTitle].map(csvCell).join(','));
  return [head.map(csvCell).join(','), ...lines].join('\n') + '\n';
}
