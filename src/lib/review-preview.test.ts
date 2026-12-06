import { describe, expect, it } from "vitest";
import {
  canPreviewReviewMeeting,
  DEFAULT_REVIEW_PREVIEW_AUDIENCE,
  parseReviewPreviewAudience,
  REVIEW_PREVIEW_AUDIENCES,
  REVIEW_PREVIEW_OPTIONS,
  REVIEW_PREVIEW_SETTING_KEY,
} from "@/lib/review-preview";
import { TENANT_WRITABLE_SETTING_KEYS, validateTenantSettingValue } from "@/lib/settings";
import type { Role } from "@/lib/types";

/**
 * The Review preview audience: who a district lets see a meeting while it is
 * in REVIEW.
 *
 * The property worth asserting is the DIRECTION of every fallback. This is a
 * visibility setting, so an unset row, a value written by a newer build, and a
 * settings read that cannot resolve a tenant all have to land on the narrower
 * audience — never the wider one. A helper that widened on an unrecognised
 * value would show every board member an unfinished agenda for as long as it
 * took anyone to notice.
 */

const NON_BOARD_ROLES: Role[] = [
  "PLATFORM_ADMIN",
  "SUPERUSER",
  "ADMIN",
  "STAFF",
  "READER",
  "PUBLIC",
];

describe("parseReviewPreviewAudience", () => {
  it("round-trips the two real values", () => {
    for (const value of REVIEW_PREVIEW_AUDIENCES) {
      expect(parseReviewPreviewAudience(value)).toBe(value);
    }
  });

  it("narrows to the president for anything it does not recognise", () => {
    // Unset row, cleared row, and a value from a build that knows a third
    // audience this one does not. All are the same question: widen, or hold?
    for (const value of [null, undefined, "", "board", "EVERYONE", "true"]) {
      expect(parseReviewPreviewAudience(value)).toBe("PRESIDENT");
    }
    expect(DEFAULT_REVIEW_PREVIEW_AUDIENCE).toBe("PRESIDENT");
  });
});

describe("canPreviewReviewMeeting", () => {
  it("keeps the board president in the audience under both settings", () => {
    // The setting only ever answers whether BOARD_MEMBER joins them, so a
    // district that picks either value must not lose its president.
    for (const audience of REVIEW_PREVIEW_AUDIENCES) {
      expect(canPreviewReviewMeeting("BOARD_PRESIDENT", audience)).toBe(true);
    }
  });

  it("admits board members only when the district opts in", () => {
    expect(canPreviewReviewMeeting("BOARD_MEMBER", "PRESIDENT")).toBe(false);
    expect(canPreviewReviewMeeting("BOARD_MEMBER", "BOARD")).toBe(true);
  });

  it("answers for board roles only, so callers keep their own role logic", () => {
    // Administrators and staff plainly see a Review meeting — that is decided
    // upstream by canViewDraftMeeting, not here. A `true` for them would make
    // this look like the whole visibility question and invite a caller to use
    // it as one.
    for (const role of NON_BOARD_ROLES) {
      for (const audience of REVIEW_PREVIEW_AUDIENCES) {
        expect(canPreviewReviewMeeting(role, audience), `${role}/${audience}`).toBe(false);
      }
    }
    expect(canPreviewReviewMeeting(null, "BOARD")).toBe(false);
    expect(canPreviewReviewMeeting(undefined, "BOARD")).toBe(false);
  });
});

describe("the settings key", () => {
  it("is writable by a tenant superuser", () => {
    // The Meeting Tools page saves every field in one batch, so a missing key
    // here does not fail its own picker — it 400s the whole page.
    expect(TENANT_WRITABLE_SETTING_KEYS.has(REVIEW_PREVIEW_SETTING_KEY)).toBe(true);
  });

  it("accepts the two audiences and refuses anything else", () => {
    for (const value of REVIEW_PREVIEW_AUDIENCES) {
      expect(validateTenantSettingValue(REVIEW_PREVIEW_SETTING_KEY, value)).toBeNull();
    }
    for (const value of ["", "board", "EVERYONE"]) {
      expect(validateTenantSettingValue(REVIEW_PREVIEW_SETTING_KEY, value)).toMatch(
        /must be one of/
      );
    }
  });
});

describe("the picker options", () => {
  it("offers exactly the audiences the parser accepts", () => {
    // The picker and the gate read the same list, so the UI cannot offer a
    // state the server would coerce away.
    expect(REVIEW_PREVIEW_OPTIONS.map((o) => o.value)).toEqual([...REVIEW_PREVIEW_AUDIENCES]);
  });
});
