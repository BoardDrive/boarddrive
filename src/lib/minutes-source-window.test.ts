import { describe, expect, it } from "vitest";
import {
  activeLineStart,
  entryStartMs,
  formatClock,
  formatOffset,
  listenWindow,
  MAX_VIDEO_OFFSET_MS,
  videoOffsetFor,
  formatClockRange,
  groupTranscriptLines,
  parseSourceWindow,
  segmentsBetween,
  speakableText,
  youtubeAtTime,
  youtubeVideoId,
} from "./minutes-source-window";

describe("parseSourceWindow", () => {
  it("keeps a well-formed window", () => {
    expect(parseSourceWindow({ startMs: 0, endMs: 5000, precision: "own" })).toEqual({
      startMs: 0,
      endMs: 5000,
      precision: "own",
    });
  });

  it.each([
    null,
    "x",
    { startMs: -1, endMs: 5, precision: "own" },
    { startMs: 5, endMs: 5, precision: "own" },
    { startMs: 0, endMs: 5, precision: "guess" },
    { startMs: "0", endMs: 5, precision: "own" },
    // the pre-release spelling — never stored, so not accepted
    { startMs: 0, endMs: 5, precision: "item" },
  ])("drops %j", (value) => {
    expect(parseSourceWindow(value)).toBeNull();
  });
});

describe("formatClock", () => {
  it("drops the hour under an hour and floors to the second", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(2_472_900)).toBe("41:12");
    expect(formatClock(6_072_000)).toBe("1:41:12");
    expect(formatClockRange({ startMs: 60_000, endMs: 125_000 })).toBe("1:00–2:05");
  });
});

describe("youtubeAtTime", () => {
  it("builds a watch link at the second for each YouTube URL shape", () => {
    expect(youtubeAtTime("https://www.youtube.com/watch?v=dQw4w9WgXcQ", 2_472_900)).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=2472s",
    );
    expect(youtubeAtTime("https://youtu.be/dQw4w9WgXcQ?si=abc", 1000)).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1s",
    );
    expect(youtubeAtTime("https://www.youtube.com/live/dQw4w9WgXcQ", 0)).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=0s",
    );
  });

  it("refuses anything that is not YouTube", () => {
    expect(youtubeAtTime("https://evil.example/watch?v=dQw4w9WgXcQ", 0)).toBeNull();
    expect(youtubeAtTime("javascript:alert(1)", 0)).toBeNull();
    expect(youtubeAtTime("not a url", 0)).toBeNull();
    expect(youtubeAtTime("https://www.youtube.com/watch?v=<script>", 0)).toBeNull();
  });
});

describe("groupTranscriptLines", () => {
  // Word-level segments, as Deepgram reports them.
  const words = (start: number, text: string, step = 0.4) =>
    text.split(" ").map((w, i) => ({ start: start + i * step, end: start + i * step + 0.3, text: w }));

  it("merges words into one line and keeps the first word's start", () => {
    const lines = groupTranscriptLines(words(10, "I move to amend the motion"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ startMs: 10_000, text: "I move to amend the motion" });
  });

  it("breaks on a pause", () => {
    const lines = groupTranscriptLines([...words(0, "is there a second"), ...words(10, "second")]);
    expect(lines.map((l) => l.text)).toEqual(["is there a second", "second"]);
    expect(lines[1].startMs).toBe(10_000);
  });

  it("breaks on a speaker change", () => {
    const lines = groupTranscriptLines([
      { start: 0, end: 1, text: "All in favor?", speaker: "Chair" },
      { start: 1.1, end: 2, text: "Aye.", speaker: "Member" },
    ]);
    expect(lines).toEqual([
      { startMs: 0, endMs: 1000, text: "All in favor?", speaker: "Chair" },
      { startMs: 1100, endMs: 2000, text: "Aye.", speaker: "Member" },
    ]);
  });

  it("caps an unpunctuated run so no line is unreadably long", () => {
    const long = Array.from({ length: 200 }, () => "word").join(" ");
    const lines = groupTranscriptLines(words(0, long, 0.5));
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(line.endMs - line.startMs).toBeLessThanOrEqual(26_000);
  });

  it("skips empty segments", () => {
    expect(groupTranscriptLines([{ start: 0, end: 1, text: "  " }])).toEqual([]);
  });
});

describe("segmentsBetween", () => {
  it("keeps segments that overlap the range, like the pipeline's window slice", () => {
    const segs = [
      { start: 0, end: 5, text: "a" },
      { start: 5, end: 10, text: "b" },
      { start: 10, end: 15, text: "c" },
    ];
    expect(segmentsBetween(segs, 6_000, 10_000).map((s) => s.text)).toEqual(["b"]);
    expect(segmentsBetween(segs, 4_000, 11_000).map((s) => s.text)).toEqual(["a", "b", "c"]);
  });
});

describe("youtubeVideoId", () => {
  it("reads the id for the embed, and refuses other hosts", () => {
    expect(youtubeVideoId("https://youtu.be/dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youtubeVideoId("https://m.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(youtubeVideoId("https://vimeo.com/123456789")).toBeNull();
  });
});

describe("activeLineStart", () => {
  const lines = [
    { startMs: 1_000, endMs: 5_000, text: "a" },
    { startMs: 6_000, endMs: 9_000, text: "b" },
    { startMs: 30_000, endMs: 33_000, text: "c" },
  ];

  it("highlights the last line that has started", () => {
    expect(activeLineStart(lines, 7_500)).toBe(6_000);
    expect(activeLineStart(lines, 5_500)).toBe(1_000);
    // A player reporting a hair early still lands on the line.
    expect(activeLineStart(lines, 5_900)).toBe(6_000);
  });

  it("highlights nothing before the first line or in a long pause", () => {
    expect(activeLineStart(lines, 0)).toBeNull();
    expect(activeLineStart(lines, 20_000)).toBeNull();
    expect(activeLineStart(lines, null)).toBeNull();
  });

  it("matches read-aloud's line exactly", () => {
    expect(activeLineStart(lines, 6_000, true)).toBe(6_000);
    expect(activeLineStart(lines, 6_500, true)).toBeNull();
  });
});

describe("video sync", () => {
  it("measures how far the video runs ahead from one heard line", () => {
    // A 3-minute waiting screen: the 25:30 caption is heard at 28:30.
    expect(videoOffsetFor(1_530_000, 1_710_000)).toBe(180_000);
    // Captions that run late give a negative offset.
    expect(videoOffsetFor(60_000, 55_500)).toBe(-4_500);
    expect(videoOffsetFor(0, 1_000.4)).toBe(1_000);
  });

  it("refuses an offset beyond the bound", () => {
    expect(videoOffsetFor(0, MAX_VIDEO_OFFSET_MS + 1)).toBeNull();
  });

  it("formats the shift for the secretary", () => {
    expect(formatOffset(180_000)).toBe("+3:00");
    expect(formatOffset(-8_000)).toBe("−0:08");
  });
});

describe("speakableText", () => {
  it("drops YouTube's speaker-change marks instead of reading them as 'greater than'", () => {
    expect(speakableText(">> I move to approve the bid. >> Second.")).toBe("I move to approve the bid. Second.");
    expect(speakableText("&gt;&gt; All in favor? &gt;&gt; Aye.")).toBe("All in favor? Aye.");
    expect(speakableText("<< Thank you")).toBe("Thank you");
  });

  it("drops bracketed sound cues", () => {
    expect(speakableText("[Music] good evening [Applause] everyone")).toBe("good evening everyone");
    expect(speakableText("what the [ __ ] happened")).toBe("what the happened");
  });

  it("returns nothing for a line that is only cues, so it is skipped", () => {
    expect(speakableText(">> [Music]")).toBe("");
  });

  it("leaves ordinary text, single symbols included, alone", () => {
    expect(speakableText("a vote of 5 > 3 passes")).toBe("a vote of 5 > 3 passes");
  });
});

describe("entryStartMs", () => {
  const lines = [
    { startMs: 757_000, endMs: 775_000, text: "good evening" },
    { startMs: 776_000, endMs: 793_000, text: "i pledge allegiance" },
  ];

  it("starts at the first words in the window, not its silent lead-in", () => {
    // The Pledge's window opens at 11:30; the first words are at 12:37.
    expect(entryStartMs(lines, { startMs: 690_000, endMs: 810_000 })).toBe(757_000);
  });

  it("falls back to the window start when nothing in it is transcribed", () => {
    expect(entryStartMs(lines, { startMs: 900_000, endMs: 960_000 })).toBe(900_000);
    expect(entryStartMs([], { startMs: 690_000, endMs: 810_000 })).toBe(690_000);
  });

  it("ignores lines that start before the window", () => {
    expect(entryStartMs(lines, { startMs: 770_000, endMs: 810_000 })).toBe(776_000);
  });
});

describe("listenWindow", () => {
  it("opens 10 seconds before the AI's placement, not a minute", () => {
    // The Pledge: window 11:30-13:30, placed at 12:30.
    expect(listenWindow({ startMs: 690_000, endMs: 810_000, precision: "own", anchorMs: 750_000 })).toMatchObject({
      startMs: 740_000,
      endMs: 810_000,
    });
  });

  it("never opens before the window, and keeps a window with no placement as it is", () => {
    expect(listenWindow({ startMs: 0, endMs: 60_000, precision: "own", anchorMs: 4_000 }).startMs).toBe(0);
    const bare = { startMs: 690_000, endMs: 810_000, precision: "own" as const };
    expect(listenWindow(bare)).toEqual(bare);
  });

  it("drops a stored placement outside its window", () => {
    expect(parseSourceWindow({ startMs: 10, endMs: 20, precision: "own", anchorMs: 99 })).not.toHaveProperty("anchorMs");
  });
});
