import { describe, expect, it } from "vitest";
import { targetIndexFor } from "./use-staged-reveal";
import type { DriveFolderSetupState } from "./use-drive-folder-setup";

/**
 * How many checklist rows a real run has actually reached — the ceiling
 * `useStagedReveal` paces the visible count toward, one row per beat, so a
 * run that finished during the video still gets walked through on screen
 * instead of flashing every row checked in the same instant the checklist
 * appears.
 *
 * The property worth pinning is the mapping itself: "sharing" mid-flight
 * means 0 rows are done yet (row 1 is the one in progress), "saving" means 1
 * is, "testing" means 2 are, and a settled run is 3 on success or stops at
 * whichever row its error actually happened on — never past it, since the
 * rows after an error never ran.
 */
function state(overrides: Partial<DriveFolderSetupState>): DriveFolderSetupState {
  return {
    phase: "sharing",
    shareOk: null,
    error: null,
    result: null,
    shareEmail: null,
    emailCopied: false,
    copyEmail: () => {},
    retry: () => {},
    title: "Setting up your Drive folder",
    ...overrides,
  };
}

describe("targetIndexFor", () => {
  it("counts up as a still-running share climbs through its phases", () => {
    expect(targetIndexFor(state({ phase: "sharing" }))).toBe(0);
    expect(targetIndexFor(state({ phase: "saving" }))).toBe(1);
    expect(targetIndexFor(state({ phase: "testing" }))).toBe(2);
  });

  it("reaches 3 only on a clean finish", () => {
    expect(targetIndexFor(state({ phase: "done" }))).toBe(3);
  });

  it("stops at the row an error actually happened on, not past it", () => {
    // not-empty never gets past the share step — phase stays "sharing".
    expect(
      targetIndexFor(state({ phase: "sharing", error: { message: "full", kind: "not-empty" } }))
    ).toBe(0);
    expect(
      targetIndexFor(state({ phase: "saving", error: { message: "share it", kind: "needs-share" } }))
    ).toBe(1);
    expect(
      targetIndexFor(state({ phase: "testing", error: { message: "share it", kind: "needs-share" } }))
    ).toBe(2);
  });

  it("never exceeds 3, whatever a caller passes", () => {
    expect(targetIndexFor(state({ phase: "done" }))).toBeLessThanOrEqual(3);
  });
});
