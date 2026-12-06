import { describe, expect, it } from "vitest";
import {
  isNoticeFrozen,
  requireUnfrozenFields,
  requireUnfrozenStructure,
} from "./publish-freeze";
import { NOTICE_FREEZE_MESSAGE } from "./notice-freeze";

/**
 * The notice/supporting-material split, which is the whole point of the module.
 *
 * These read as product rules rather than unit tests on purpose: each one is a
 * sentence someone could disagree with, and the disagreement should show up
 * here rather than in a district's posted agenda.
 */

describe("what counts as frozen", () => {
  it("freezes published and archived meetings", () => {
    expect(isNoticeFrozen("PUBLISHED")).toBe(true);
    expect(isNoticeFrozen("ARCHIVED")).toBe(true);
  });

  it("leaves drafts and review meetings alone", () => {
    expect(isNoticeFrozen("DRAFT")).toBe(false);
    expect(isNoticeFrozen("REVIEW")).toBe(false);
  });
});

describe("structural changes", () => {
  it("allows adding and removing on a draft", () => {
    expect(requireUnfrozenStructure("DRAFT")).toBeNull();
  });

  it("refuses adding or removing once published", () => {
    expect(requireUnfrozenStructure("PUBLISHED")?.status).toBe(403);
  });
});

describe("field changes on a published agenda", () => {
  it("refuses a rename — a renamed item is a different notice", () => {
    expect(requireUnfrozenFields("PUBLISHED", "item", { title: "New" })?.status).toBe(403);
  });

  it("refuses making something private, which removes it from the public agenda", () => {
    expect(requireUnfrozenFields("PUBLISHED", "item", { isPrivate: true })?.status).toBe(403);
    expect(requireUnfrozenFields("PUBLISHED", "section", { isPrivate: true })?.status).toBe(403);
  });

  it("refuses reordering, which changes the posted document", () => {
    expect(requireUnfrozenFields("PUBLISHED", "section", { sortOrder: 3 })?.status).toBe(403);
  });

  it("refuses moving the meeting itself", () => {
    expect(requireUnfrozenFields("PUBLISHED", "meeting", { date: "2026-09-01" })?.status).toBe(403);
    expect(requireUnfrozenFields("PUBLISHED", "meeting", { location: "Elsewhere" })?.status).toBe(403);
  });

  it("allows supporting material — the reason this is field-granular at all", () => {
    // A packet supplemented after posting is normal board practice. If this
    // ever starts failing, the freeze has overreached.
    expect(requireUnfrozenFields("PUBLISHED", "item", { description: "Background" })).toBeNull();
    expect(requireUnfrozenFields("PUBLISHED", "item", { aiSummary: "…" })).toBeNull();
    expect(requireUnfrozenFields("PUBLISHED", "section", { description: "…" })).toBeNull();
    expect(requireUnfrozenFields("PUBLISHED", "section", { motion: "…" })).toBeNull();
  });

  it("allows the recommended action — it is board-only, never public notice", () => {
    // `agenda-model.ts` emits recommendedAction for boardVersion only, and the
    // viewer gates it on showBoardOnly, so the public agenda never carried it.
    // Boards refine motion wording right up to the meeting.
    expect(
      requireUnfrozenFields("PUBLISHED", "item", { recommendedAction: "Approve as amended" })
    ).toBeNull();
    expect(
      requireUnfrozenFields("PUBLISHED", "item", { recommendedActionType: "STATEMENT" })
    ).toBeNull();
  });

  it("allows unpublishing through the meeting route — that IS the amendment path", () => {
    expect(requireUnfrozenFields("PUBLISHED", "meeting", { status: "DRAFT" })).toBeNull();
  });

  it("ignores keys the caller sent as undefined", () => {
    // A client spreading a whole object and changing one field must be judged
    // on what it changed, not on the shape it happened to send.
    expect(
      requireUnfrozenFields("PUBLISHED", "item", { title: undefined, description: "New" })
    ).toBeNull();
  });

  it("refuses as soon as any one key is notice-bearing", () => {
    expect(
      requireUnfrozenFields("PUBLISHED", "item", { description: "fine", title: "not fine" })
        ?.status
    ).toBe(403);
  });

  it("permits everything on a draft", () => {
    expect(requireUnfrozenFields("DRAFT", "item", { title: "New", isPrivate: true })).toBeNull();
  });
});

describe("notice fields re-sent unchanged", () => {
  // The item editor autosaves the item's title on every keystroke in the
  // description. Judging that key by presence alone made a published agenda
  // reject the supporting material it is meant to accept — the whole item
  // editor returned 403 and saved nothing.
  const storedItem = {
    title: "A. Bus lease renewal",
    sortOrder: 1,
    isPrivate: false,
    recommendedAction: "Approve as presented",
    recommendedActionType: "MOTION",
  };

  it("allows a description edit that carries the item's unchanged notice fields", () => {
    expect(
      requireUnfrozenFields(
        "PUBLISHED",
        "item",
        { ...storedItem, description: "Updated background" },
        storedItem
      )
    ).toBeNull();
  });

  it("still refuses when one of those fields actually differs", () => {
    expect(
      requireUnfrozenFields(
        "PUBLISHED",
        "item",
        { ...storedItem, title: "A. Bus lease renewal (revised)" },
        storedItem
      )?.status
    ).toBe(403);
  });

  it("treats a cleared field and a null column as the same absence", () => {
    expect(
      requireUnfrozenFields("PUBLISHED", "meeting", { location: "" }, { location: null })
    ).toBeNull();
    // …but clearing a field that HAD a value is a change to notice.
    expect(
      requireUnfrozenFields(
        "PUBLISHED",
        "meeting",
        { location: "" },
        { location: "District Board Room" }
      )?.status
    ).toBe(403);
  });

  it("compares sortOrder across the number/string boundary a form introduces", () => {
    expect(requireUnfrozenFields("PUBLISHED", "section", { sortOrder: "3" }, { sortOrder: 3 })).toBeNull();
    expect(
      requireUnfrozenFields("PUBLISHED", "section", { sortOrder: 4 }, { sortOrder: 3 })?.status
    ).toBe(403);
  });

  it("stays conservative for a field the caller did not supply the current value for", () => {
    // Omitting `current`, or a key within it, must not loosen the guard.
    expect(requireUnfrozenFields("PUBLISHED", "item", { title: "A. Same" }, {})?.status).toBe(403);
    expect(
      requireUnfrozenFields("PUBLISHED", "item", { title: "A. Same" }, { sortOrder: 1 })?.status
    ).toBe(403);
  });
});

describe("what a refusal says", () => {
  // The editor disables these controls and explains the split in a banner
  // built from the same module, so a refusal that ever does reach a user has
  // to agree with what the page already told them.
  it("refuses with the shared message the editor explains", async () => {
    await expect(requireUnfrozenStructure("PUBLISHED")!.json()).resolves.toEqual({
      error: NOTICE_FREEZE_MESSAGE,
    });
    await expect(
      requireUnfrozenFields("PUBLISHED", "meeting", { date: "2026-09-01" })!.json()
    ).resolves.toEqual({ error: NOTICE_FREEZE_MESSAGE });
  });
});
