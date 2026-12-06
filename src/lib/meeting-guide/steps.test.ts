import { describe, expect, it } from "vitest";
import {
  EMPTY_GUIDE_SNAPSHOT,
  GUIDE_STEPS,
  completedSteps,
  guideMeetingId,
  stepHref,
  type MeetingGuideSnapshot,
} from "./steps";

const snap = (over: Partial<MeetingGuideSnapshot> = {}): MeetingGuideSnapshot => ({
  ...EMPTY_GUIDE_SNAPSHOT,
  meetingId: "m1",
  meetingDate: "2026-10-30",
  ...over,
});

const step = (id: string) => GUIDE_STEPS.find((s) => s.id === id)!;

describe("GUIDE_STEPS", () => {
  it("has unique ids", () => {
    const ids = GUIDE_STEPS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("covers one meeting, from its details to its filed minutes", () => {
    expect(GUIDE_STEPS[0].id).toBe("confirm-details");
    expect(GUIDE_STEPS[GUIDE_STEPS.length - 1].id).toBe("file-minutes");
  });

  it("keeps every step to a 3-5 word phrase, or a short product name", () => {
    for (const s of GUIDE_STEPS) {
      const words = s.title.split(/\s+/).length;
      const minWords = s.title.endsWith(" Maker") || s.title.includes("Quality Review") ? 2 : 3;
      expect(words, s.title).toBeGreaterThanOrEqual(minWords);
      expect(words, s.title).toBeLessThanOrEqual(5);
    }
  });

  it("names steps as repeatable work, not a first time", () => {
    for (const s of GUIDE_STEPS) expect(s.title.toLowerCase()).not.toContain("first");
  });
});

describe("completedSteps", () => {
  it("checks data-backed steps from the meeting, not from clicks", () => {
    const done = completedSteps(
      snap({ itemCount: 2, attachmentCount: 1, published: true }),
      new Set()
    );
    expect(done.has("add-item")).toBe(true);
    expect(done.has("attach")).toBe(true);
    expect(done.has("publish")).toBe(true);
    expect(done.has("mark-ready")).toBe(false);
  });

  it("lets Show me check off only the steps no data can answer", () => {
    const done = completedSteps(snap(), new Set(["preview-print", "publish", "add-item"]));
    expect(done.has("preview-print")).toBe(true);
    // Pointing at Publish must never claim the agenda was published.
    expect(done.has("publish")).toBe(false);
    expect(done.has("add-item")).toBe(false);
  });

  it("checks AI minutes off once a run has finished", () => {
    expect(completedSteps(snap(), new Set()).has("ai-minutes")).toBe(false);
    expect(completedSteps(snap({ aiMinutes: true }), new Set()).has("ai-minutes")).toBe(true);
  });

  it("checks Minutes Quality Review off once a run has finished", () => {
    expect(completedSteps(snap(), new Set()).has("minutes-quality-review")).toBe(false);
    expect(
      completedSteps(snap({ minutesQualityReviewed: true }), new Set()).has("minutes-quality-review")
    ).toBe(true);
  });

  it("checks capture and draft off when minutes are finalized", () => {
    const done = completedSteps(snap({ minutesFinalized: true }), new Set());
    expect(done.has("finalize-minutes")).toBe(true);
    expect(done.has("capture-minutes")).toBe(true);
    expect(done.has("draft-minutes")).toBe(true);
  });

});

describe("stepHref", () => {
  it("resolves each page under the tenant prefix", () => {
    const s = snap({ firstItemId: "i1" });
    expect(stepHref(step("publish"), s, "/board")).toBe("/board/meetings/m1/edit");
    expect(stepHref(step("attach"), s, "/board")).toBe("/board/meetings/m1/items/i1");
    expect(stepHref(step("ai-minutes"), s, "/board")).toBe("/board/meetings/m1/minutes-review");
    expect(stepHref(step("minutes-quality-review"), s, "/board")).toBe(
      "/board/meetings/m1/minutes-review"
    );
  });

  it("has no item page before the meeting has an item", () => {
    expect(stepHref(step("attach"), snap(), "/board")).toBeNull();
  });

  it("keeps the demo off the minutes editor it does not have", () => {
    expect(stepHref(step("ai-minutes"), snap(), "/demo", { demo: true })).toBe(
      "/demo/meetings/m1/edit"
    );
  });

});

describe("guideMeetingId", () => {
  it("names the meeting on the guide's pages", () => {
    expect(guideMeetingId("/meetings/m1/edit")).toBe("m1");
    expect(guideMeetingId("/meetings/m1/items/i1")).toBe("m1");
    expect(guideMeetingId("/meetings/m1/minutes-review")).toBe("m1");
  });

  it("shows on the agenda viewer only while Minutes Mode is open", () => {
    expect(guideMeetingId("/meetings/m1")).toBeNull();
    expect(guideMeetingId("/meetings/m1", true)).toBe("m1");
  });

  it("stays off every other page", () => {
    for (const p of ["/dashboard", "/archive", "/meetings/m1/podcast", "/meetings/m1/summary-maker"]) {
      expect(guideMeetingId(p, true), p).toBeNull();
    }
  });
});
