import { describe, expect, it } from "vitest";

import { PROMPT_REGISTRY, type PromptKey } from "./prompts";

/**
 * The Brief level shortens the narrative paragraph and nothing else.
 *
 * That is the whole contract of the level, and it is easy to break by editing
 * one prompt and not the other — the three minutes prompts are near-duplicates
 * of each other, so a "tighten the output" edit aimed at the summary paragraph
 * lands just as easily on the key-point table sitting below it. These tests
 * pin the parts that must NOT move.
 */

function promptText(key: PromptKey): string {
  const meta = PROMPT_REGISTRY.find((p) => p.key === key);
  if (!meta) throw new Error(`No prompt registered for ${key}`);
  return meta.defaultValue;
}

/** Pull one "CRITICAL REQUIREMENT #n" block out of a prompt. */
function requirementBlock(key: PromptKey, n: number): string {
  const text = promptText(key);
  const start = text.indexOf(`CRITICAL REQUIREMENT #${n}`);
  expect(start, `${key} has no CRITICAL REQUIREMENT #${n}`).toBeGreaterThan(-1);
  const next = text.indexOf(`CRITICAL REQUIREMENT #${n + 1}`, start);
  return text.slice(start, next === -1 ? undefined : next);
}

describe("minutes detail levels", () => {
  it("gives brief and summary the identical key-points formula", () => {
    // Requirement #2 is the time-based key-point table. Brief is a shorter
    // narrative of the same record, so this block must stay byte-identical
    // between the two levels a user can actually pick.
    expect(requirementBlock("meeting_minutes_brief", 2)).toBe(
      requirementBlock("meeting_minutes_summary", 2)
    );
  });

  it("keeps the full key-point counts in the brief prompt", () => {
    const keyPoints = requirementBlock("meeting_minutes_brief", 2);
    expect(keyPoints).toContain("Duration < 5 minutes → 0 key points");
    expect(keyPoints).toContain("Duration 30-34 minutes → 7 key points");
    expect(keyPoints).toContain("Duration 35+ minutes → 7 key points maximum");
  });

  it("caps the brief narrative at three sentences by duration", () => {
    const summaryRule = requirementBlock("meeting_minutes_brief", 1);
    expect(summaryRule).toContain("durationMinutes < 3   → EXACTLY 1 sentence");
    expect(summaryRule).toContain("durationMinutes 3 to under 7 → EXACTLY 2 sentences");
    expect(summaryRule).toContain("durationMinutes 7 or more → EXACTLY 3 sentences");
  });

  it("no longer scales the brief narrative with duration", () => {
    // The old rule multiplied a word target by duration and topped out at 85
    // words — six or so sentences on a long item, which is what made "brief"
    // not feel brief.
    const brief = promptText("meeting_minutes_brief");
    expect(brief).not.toContain("0.17");
    expect(brief).not.toContain("MAX_WORDS");
    expect(brief).not.toContain("TARGET_WORDS");
  });

  it("leaves the summary level scaling by word count as before", () => {
    // Normal is the unchanged default; a stray edit here changes what every
    // district already gets.
    const summary = promptText("meeting_minutes_summary");
    expect(summary).toContain("0.67");
    expect(summary).toContain("NO SUMMARY MAY EXCEED 335 WORDS");
  });

  it("keeps the closed-session OMA citations at the brief level", () => {
    // Shortening prose must never cost a legally required citation.
    const brief = promptText("meeting_minutes_brief");
    expect(brief).toContain("5 ILCS 120/2(c)");
  });
});
