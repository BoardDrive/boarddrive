import { describe, expect, it } from "vitest";
import { localToday, minutesNextStep } from "./minutes-next-step";

const base = { meetingDate: "2026-10-09", finished: false, approvedUploaded: false };

describe("minutesNextStep", () => {
  it("points at nothing before the meeting day", () => {
    expect(minutesNextStep({ ...base, today: "2026-10-01" })).toEqual({ next: null, muted: []});
  });
  it("points at capture on the day", () => {
    expect(minutesNextStep({ ...base, today: "2026-10-09" })).toEqual({ next: "capture", muted: []});
  });
  it("greys capture and points at the draft the day after", () => {
    expect(minutesNextStep({ ...base, today: "2026-10-10" })).toEqual({
      next: "edit-minutes",
      muted: ["capture"],
    });
  });
  it("points at Export, not the draft, once step 3 has begun", () => {
    const expected = { next: "finalize-minutes", muted: ["capture", "edit-minutes"] };
    expect(minutesNextStep({ ...base, today: "2026-10-12", finished: true })).toEqual(expected);
    // Still Finalize on and after the next meeting's day: nothing hands the
    // pointer to the upload until the approved copy is filed (then nothing).
    expect(minutesNextStep({ ...base, today: "2026-10-30", finished: true })).toEqual(expected);
  });
  it("greys every step once the approved copy is filed, and points at none", () => {
    expect(
      minutesNextStep({ ...base, today: "2026-10-20", finished: true, approvedUploaded: true })
    ).toEqual({ next: null, muted: ["capture", "edit-minutes", "finalize-minutes"] });
  });
  it("stops pointing after 60 days, but keeps greying what is behind", () => {
    // 2026-10-09 + 60 days = 2026-12-08: the last day it still points.
    expect(minutesNextStep({ ...base, today: "2026-12-08" }).next).toBe("edit-minutes");
    expect(minutesNextStep({ ...base, today: "2026-12-09" })).toEqual({ next: null, muted: ["capture"] });
    expect(minutesNextStep({ ...base, today: "2026-12-09", finished: true })).toEqual({
      next: null,
      muted: ["capture", "edit-minutes"],
    });
  });
});

describe("localToday", () => {
  it("pads month and day", () => {
    expect(localToday(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
});
