import { describe, expect, it } from "vitest";
import {
  canEditItem,
  canViewItem,
  canViewPrivateAttachmentForItem,
  canViewPrivateSection,
  filterSectionsForUser,
} from "@/lib/permissions";

/**
 * What STAFF may read on an agenda, across two independent axes.
 *
 *   1. OWNERSHIP — `canViewItem`. Until a meeting publishes, a STAFF user sees
 *      only the items they created. Once it publishes their view is
 *      reader-equivalent: every public item, same as the public agenda.
 *   2. PRIVACY — `filterSectionsForUser`, which STAFF has never been inside. A
 *      private section keeps its title and loses its items; a private item
 *      keeps its title and loses its body. This holds at every status, and it
 *      holds even for items STAFF created themselves.
 *
 * The two are easy to confuse and were briefly collapsed: ownership was removed
 * so STAFF could read the whole agenda while drafting. That also handed them
 * the board's private note on every colleague's item, because the AI rule is
 * written against ownership — it hides AI from STAFF only once a meeting is
 * PUBLISHED, which is safe exactly when the only unpublished items they can see
 * are their own (the Private note on those is one they wrote). Ownership is
 * back, and these cases pin both axes so neither is mistaken for the other.
 *
 * Note the layering: `filterSectionsForUser` does NOT apply ownership, so the
 * first case below is a statement about the privacy pass alone. Ownership is
 * applied by `canViewItem`, composed on top in mapSection and the item routes.
 */

const staff = { id: "staff-1", role: "STAFF" as const };

const agenda = () => [
  {
    isPrivate: false,
    description: "Public section",
    motion: "Board motion text",
    items: [
      {
        isPrivate: false,
        title: "Mine",
        description: "Body of my own item",
        recommendedAction: "Approve",
        aiSummary: "summary",
        itemSummary: "board summary",
        attachments: [{ id: "a1" }],
        createdBy: "staff-1",
      },
      {
        isPrivate: false,
        title: "A colleague's",
        description: "Body of someone else's item",
        recommendedAction: "Approve",
        aiSummary: "summary",
        itemSummary: "board summary",
        attachments: [{ id: "a2" }],
        createdBy: "staff-2",
      },
      {
        isPrivate: true,
        title: "Private item in a public section",
        description: "Closed-session body",
        recommendedAction: "Approve",
        aiSummary: "summary",
        itemSummary: "board summary",
        attachments: [{ id: "a3" }],
        createdBy: "staff-1",
      },
    ],
  },
  {
    isPrivate: true,
    description: "Closed session",
    motion: "Closed-session motion",
    items: [
      {
        isPrivate: false,
        title: "Item inside the closed session",
        description: "Closed-session body",
        recommendedAction: "Approve",
        aiSummary: "summary",
        itemSummary: "board summary",
        attachments: [{ id: "a4" }],
        createdBy: "staff-1",
      },
    ],
  },
];

describe("what STAFF see on an agenda", () => {
  it("leaves a colleague's public item to the privacy pass — ownership is a separate layer", () => {
    const [publicSection] = filterSectionsForUser(agenda(), staff);
    const colleague = publicSection.items.find((i) => i.title === "A colleague's");
    expect(colleague).toBeDefined();
    expect(colleague?.description).toBe("Body of someone else's item");
    expect(colleague?.attachments).toHaveLength(1);
  });

  it("blanks a private item's body even when STAFF created it", () => {
    const [publicSection] = filterSectionsForUser(agenda(), staff);
    const priv = publicSection.items.find((i) => i.isPrivate);
    expect(priv?.description).toBe("");
    expect(priv?.recommendedAction).toBe("");
    expect(priv?.aiSummary).toBeNull();
    // The board summary is a second board-only field on the item and follows
    // the Private note across the same boundary.
    expect(priv?.itemSummary).toBeNull();
    expect(priv?.attachments).toEqual([]);
  });

  it("empties a private section, including items STAFF created", () => {
    const [, closedSection] = filterSectionsForUser(agenda(), staff);
    expect(closedSection.items).toEqual([]);
    expect(closedSection.description).toBe("");
    expect(closedSection.motion).toBe("");
  });

  it("never admits STAFF to private content", () => {
    expect(canViewPrivateSection(staff)).toBe(false);
  });

  it("hides a colleague's item until the meeting publishes", () => {
    // The ownership axis, which the privacy pass above does not apply.
    const mine = { createdBy: "staff-1" };
    const theirs = { createdBy: "staff-2" };
    for (const status of ["DRAFT", "REVIEW"] as const) {
      expect(canViewItem(staff, mine, status)).toBe(true);
      expect(canViewItem(staff, theirs, status)).toBe(false);
    }
    // Published: reader-equivalent, so authorship stops mattering.
    expect(canViewItem(staff, theirs, "PUBLISHED")).toBe(true);
  });

  it("applies the ownership axis to STAFF only", () => {
    const theirs = { createdBy: "someone-else" };
    for (const role of ["ADMIN", "SUPERUSER", "BOARD_MEMBER", "READER"] as const) {
      expect(canViewItem({ id: "u", role }, theirs, "DRAFT")).toBe(true);
    }
    // Anonymous callers are gated by the meeting-level checks upstream.
    expect(canViewItem(null, theirs, "DRAFT")).toBe(true);
  });
});

describe("reading is not editing", () => {
  it("STAFF may edit only their own items", () => {
    expect(canEditItem(staff, "staff-1")).toBe(true);
    expect(canEditItem(staff, "staff-2")).toBe(false);
  });

  it("keeps the private-attachment creator exception on unpublished meetings", () => {
    // Narrower than the item read above: a private attachment on a STAFF
    // member's own public item stays visible to them until the meeting
    // publishes, and never opens on a colleague's item.
    const ctx = {
      itemIsPrivate: false,
      sectionIsPrivate: false,
      meetingStatus: "DRAFT",
    };
    expect(
      canViewPrivateAttachmentForItem(staff, { ...ctx, itemCreatedBy: "staff-1" })
    ).toBe(true);
    expect(
      canViewPrivateAttachmentForItem(staff, { ...ctx, itemCreatedBy: "staff-2" })
    ).toBe(false);
    expect(
      canViewPrivateAttachmentForItem(staff, {
        ...ctx,
        itemCreatedBy: "staff-1",
        meetingStatus: "PUBLISHED",
      })
    ).toBe(false);
  });
});
