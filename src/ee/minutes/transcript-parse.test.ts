import { describe, expect, it } from "vitest";
import { clockToSeconds, parseTimedTranscript } from "./transcript-parse";

describe("clockToSeconds", () => {
  it("reads hours, minutes, seconds and either fraction separator", () => {
    expect(clockToSeconds("01:02:26")).toBe(3746);
    expect(clockToSeconds("02:26")).toBe(146);
    expect(clockToSeconds("00:00:01.500")).toBe(1.5);
    expect(clockToSeconds("00:00:01,500")).toBe(1.5);
  });

  it("refuses what is not a clock", () => {
    expect(clockToSeconds("00:61")).toBeNull();
    expect(clockToSeconds("12")).toBeNull();
  });
});

describe("parseTimedTranscript — WebVTT", () => {
  // The shape of a Vimeo caption export: header, numbered cues, ms timings.
  const vtt = [
    "WEBVTT",
    "",
    "NOTE produced by Vimeo",
    "",
    "1",
    "00:35:01.120 --> 00:35:04.000",
    "I move we approve the consent agenda.",
    "",
    "2",
    "00:35:04.000 --> 00:35:06.500 align:start",
    "<v Member Lee>Second.</v>",
    "",
    "3",
    "00:35:06.500 --> 00:35:09.000",
    "All in favor?",
    "Aye.",
    "",
  ].join("\n");

  it("keeps every cue's real timing", () => {
    const result = parseTimedTranscript(vtt);
    expect(result?.segments).toEqual([
      { start: 2101.12, end: 2104, text: "I move we approve the consent agenda." },
      { start: 2104, end: 2106.5, text: "Second.", speaker: "Member Lee" },
      { start: 2106.5, end: 2109, text: "All in favor? Aye." },
    ]);
    expect(result?.durationSeconds).toBe(2109);
  });

  it("returns clean text, without cue numbers or timing lines", () => {
    const text = parseTimedTranscript(vtt)?.text ?? "";
    expect(text).not.toMatch(/-->|WEBVTT|^1 /);
    expect(text).toContain("approve the consent agenda");
  });

  it("collapses rolling captions that repeat the previous cue", () => {
    const rolling = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nGood evening.\n\n00:00:02.000 --> 00:00:03.000\nGood evening.\n\n00:00:03.000 --> 00:00:04.000\nWelcome.\n";
    const segments = parseTimedTranscript(rolling)?.segments ?? [];
    expect(segments.map((s) => s.text)).toEqual(["Good evening.", "Welcome."]);
    expect(segments[0].end).toBe(3);
  });
});

describe("parseTimedTranscript — SRT", () => {
  it("reads comma-millisecond timings", () => {
    const srt = "1\r\n00:00:01,000 --> 00:00:03,000\r\nCall to order.\r\n\r\n2\r\n00:00:03,000 --> 00:00:05,250\r\nRoll call.\r\n";
    expect(parseTimedTranscript(srt)?.segments).toEqual([
      { start: 1, end: 3, text: "Call to order." },
      { start: 3, end: 5.25, text: "Roll call." },
    ]);
  });
});

describe("parseTimedTranscript — inline stamps in .txt", () => {
  it("reads a speaker label with a trailing time (Otter style)", () => {
    const txt = "Speaker 1  0:03\nGood evening, everyone.\n\nSpeaker 2  0:15\nThank you.\n\nSpeaker 1  1:02\nFirst item.\n";
    expect(parseTimedTranscript(txt)?.segments).toEqual([
      { start: 3, end: 15, text: "Good evening, everyone.", speaker: "Speaker 1" },
      { start: 15, end: 62, text: "Thank you.", speaker: "Speaker 2" },
      { start: 62, end: 62, text: "First item.", speaker: "Speaker 1" },
    ]);
  });

  it("reads bracketed leading stamps with a speaker", () => {
    const txt = "[00:00:05] Chair: Call to order.\n[00:00:20] Clerk: All present.\n[00:01:00] Chair: Next item.";
    const segments = parseTimedTranscript(txt)?.segments ?? [];
    expect(segments.map((s) => [s.start, s.speaker, s.text])).toEqual([
      [5, "Chair", "Call to order."],
      [20, "Clerk", "All present."],
      [60, "Chair", "Next item."],
    ]);
  });
});

describe("parseTimedTranscript — files it must leave alone", () => {
  it("is null for an untimed transcript", () => {
    expect(parseTimedTranscript("The board met at the high school. The chair called the meeting to order.")).toBeNull();
  });

  it("is null for prose that only mentions a time or two", () => {
    const txt = "The meeting began at 7:00 p.m.\nDiscussion continued.\nThe board recessed at 8:15.\nNothing else happened.";
    expect(parseTimedTranscript(txt)).toBeNull();
  });

  it("is null when the stamps do not form a timeline", () => {
    const txt = "[00:30:00] a\n[00:05:00] b\n[00:40:00] c\n[00:01:00] d\n[00:50:00] e";
    expect(parseTimedTranscript(txt)).toBeNull();
  });
});
