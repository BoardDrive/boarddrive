import { describe, expect, it } from "vitest";
import { canViewDraftMeeting, canViewPrivateSection } from "@/lib/permissions";
import { canPreviewReviewMeeting } from "@/lib/review-preview";
import type { Role } from "@/lib/types";

/**
 * DRAFT belongs to the people who write the agenda.
 *
 * The rule these pin is deliberately one a reader can hold in their head, and
 * one every surface can enforce identically: no board role sees a draft, and
 * the board's early look is REVIEW. `canViewDraftMeeting` takes no date and
 * never has, so any "board members see recent drafts" behaviour could only
 * ever live in a caller that filtered by date — which is exactly the kind of
 * per-caller rule that drifts out of agreement with the others.
 */

const AGENDA_WRITERS: Role[] = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "STAFF"];
const BOARD_ROLES: Role[] = ["BOARD_PRESIDENT", "BOARD_MEMBER"];
const OUTSIDERS: Role[] = ["READER", "PUBLIC"];

const as = (role: Role) => ({ id: "u1", role });

describe("canViewDraftMeeting", () => {
  it("covers the roles that build the agenda", () => {
    for (const role of AGENDA_WRITERS) {
      expect(canViewDraftMeeting(as(role)), role).toBe(true);
    }
  });

  it("excludes both board roles", () => {
    // The whole point: there is no date argument to this function and there
    // never was, so "board members see recent drafts" could only ever be true
    // in the one caller that filtered by date. Now it is false everywhere,
    // which is a rule the four surfaces can hold consistently.
    for (const role of BOARD_ROLES) {
      expect(canViewDraftMeeting(as(role)), role).toBe(false);
    }
  });

  it("excludes readers, the public, and anonymous callers", () => {
    for (const role of OUTSIDERS) {
      expect(canViewDraftMeeting(as(role)), role).toBe(false);
    }
    expect(canViewDraftMeeting(null)).toBe(false);
  });
});

describe("what the board keeps", () => {
  it("still sees private content on the meetings it can open", () => {
    // Losing DRAFT must not be read as losing the board's standing. Private
    // sections and attachments are a separate axis and are untouched — a board
    // member who opens a published or review meeting sees closed-session
    // material exactly as before.
    for (const role of BOARD_ROLES) {
      expect(canViewPrivateSection(as(role)), role).toBe(true);
    }
  });

  it("gets its early look from REVIEW instead", () => {
    // The replacement path, and the reason dropping DRAFT is not a net loss of
    // access for a district that wants the board reading early.
    expect(canPreviewReviewMeeting("BOARD_PRESIDENT", "PRESIDENT")).toBe(true);
    expect(canPreviewReviewMeeting("BOARD_MEMBER", "BOARD")).toBe(true);
  });

  it("keeps DRAFT and REVIEW independent", () => {
    // No role is draft-capable BECAUSE it is review-capable, or vice versa.
    // These are two axes now, and a caller gating a whole query on "any
    // unpublished status" has to ask both — see getDashboardMeetings and the
    // sidebar feed.
    for (const role of BOARD_ROLES) {
      expect(canViewDraftMeeting(as(role))).toBe(false);
      expect(canPreviewReviewMeeting(role, "BOARD")).toBe(true);
    }
    for (const role of AGENDA_WRITERS) {
      expect(canViewDraftMeeting(as(role))).toBe(true);
      expect(canPreviewReviewMeeting(role, "BOARD")).toBe(false);
    }
  });
});
