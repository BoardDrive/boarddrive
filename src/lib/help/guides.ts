import videos from "../../../help/videos.json";

/**
 * Step-by-step guides on the help site (help/articles/<slug>.html) and their
 * videos. A topic names its guide in `HelpTopic.guide`; the guide's video is
 * the one "Watch video" plays, so the in-app help and the help site serve the
 * very same file.
 *
 * help/videos.json is written by scripts/local/_upload-help-videos.ts, which
 * uploads each guide's video, captions and poster to the public help Blob
 * store under content-addressed names — a re-recorded video gets a new URL,
 * so nothing is ever served stale from a cache.
 *
 * Client-safe: static JSON only.
 */
export interface GuideVideo {
  mp4: string;
  vtt: string;
  poster: string;
}

const VIDEOS = videos as Record<string, GuideVideo & { hash: string; seconds: number }>;

export function guideVideo(guide: string | undefined): GuideVideo | null {
  if (!guide) return null;
  const v = VIDEOS[guide];
  return v ? { mp4: v.mp4, vtt: v.vtt, poster: v.poster } : null;
}

/** Every guide that has an uploaded video. */
export function guidesWithVideo(): string[] {
  return Object.keys(VIDEOS);
}

/**
 * How long a guide's video runs, in whole seconds (the end of its last
 * caption cue), or null for a slug with no video. The help-video gift card
 * (src/lib/help/rewards.ts) refuses a "watched" claim made sooner than most of
 * this after the video started.
 */
export function guideVideoSeconds(guide: string): number | null {
  const v = Object.hasOwn(VIDEOS, guide) ? VIDEOS[guide] : undefined;
  return v && v.seconds > 0 ? v.seconds : null;
}
