import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { HELP_TOPICS } from "@/lib/help/registry";
import { guideVideo, guideVideoSeconds, guidesWithVideo } from "@/lib/help/guides";

/**
 * The in-app help and the help site must play the same videos. A topic's
 * `guide` names a help-site article, and that article's video — uploaded to
 * the public help Blob store and listed in help/videos.json — is what "Watch
 * video" plays. These keep the two sides pointing at each other.
 */
const ARTICLES = path.join(process.cwd(), "help/articles");

// Guides no topic claims yet, and why. Add a topic rather than growing this.
const UNCLAIMED: Record<string, string> = {
  "item-description": "no in-app topic for editing an item yet",
  "meeting-start-to-finish": "a walkthrough across many topics, not the answer to one",
};

describe("help guides", () => {
  const withGuide = HELP_TOPICS.filter((t) => t.guide);

  it("every topic's guide is a real help-site article with an uploaded video", () => {
    for (const t of withGuide) {
      expect(fs.existsSync(path.join(ARTICLES, `${t.guide}.html`)), `${t.id} → ${t.guide}.html`).toBe(true);
      expect(guideVideo(t.guide), `${t.id} → ${t.guide} has no entry in help/videos.json`).not.toBeNull();
    }
  });

  it("each guide belongs to one topic", () => {
    const seen = new Map<string, string>();
    for (const t of withGuide) {
      expect(seen.get(t.guide!), `${t.guide} claimed by both ${seen.get(t.guide!)} and ${t.id}`).toBeUndefined();
      seen.set(t.guide!, t.id);
    }
  });

  it("every uploaded guide video is claimed by a topic", () => {
    const claimed = new Set(withGuide.map((t) => t.guide));
    const orphans = guidesWithVideo().filter((g) => !claimed.has(g) && !(g in UNCLAIMED));
    expect(orphans).toEqual([]);
  });

  it("the help site article plays the same file the app does", () => {
    for (const g of guidesWithVideo()) {
      const file = path.join(ARTICLES, `${g}.html`);
      if (!fs.existsSync(file)) continue;
      expect(fs.readFileSync(file, "utf8"), `${g}.html should embed ${guideVideo(g)!.mp4}`).toContain(guideVideo(g)!.mp4);
    }
  });

  it("guide videos are public https URLs", () => {
    for (const g of guidesWithVideo()) {
      const v = guideVideo(g)!;
      for (const url of [v.mp4, v.vtt, v.poster]) expect(url).toMatch(/^https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\/help\//);
    }
  });

  it("every guide video records its length (the help-video gift card's minimum watch time)", () => {
    for (const g of guidesWithVideo()) {
      expect(guideVideoSeconds(g), `${g} has no seconds in help/videos.json — run _upload-help-videos.ts --durations`).toBeGreaterThan(0);
    }
    expect(guideVideoSeconds("not-a-guide")).toBeNull();
    expect(guideVideoSeconds("__proto__")).toBeNull();
  });
});
