import { describe, expect, it } from "vitest";
import { aiVisibleSections, aiVisibleItems, aiVisibleAttachmentsForTargetedReview } from "./ai-privacy";

/**
 * These two filters are the closed-session gate. `src/ee/ai/openai-compat.ts`
 * sends agenda prose to the vendor unredacted on the explicit assumption that
 * callers have already applied them, so a regression here is a FERPA-grade
 * disclosure — student discipline or special-education material leaving the
 * district — not a cosmetic bug.
 *
 * The private-ITEM case is the one that was actually broken in every caller:
 * the section filter was there, and an item flagged private inside a public
 * section sailed straight through it.
 */

describe("aiVisibleSections", () => {
  it("drops private sections", () => {
    const sections = [
      { id: "public", isPrivate: false },
      { id: "closed", isPrivate: true },
    ];
    expect(aiVisibleSections(sections).map((s) => s.id)).toEqual(["public"]);
  });

  it("keeps every public section, in order", () => {
    const sections = [
      { id: "a", isPrivate: false },
      { id: "b", isPrivate: false },
    ];
    expect(aiVisibleSections(sections).map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("returns nothing when the whole agenda is closed session", () => {
    expect(aiVisibleSections([{ id: "x", isPrivate: true }])).toEqual([]);
  });
});

describe("aiVisibleItems", () => {
  it("drops a private item even though its section is public", () => {
    const items = [
      { id: "open", isPrivate: false },
      { id: "personnel", isPrivate: true },
    ];
    expect(aiVisibleItems(items).map((i) => i.id)).toEqual(["open"]);
  });

  it("does not mutate the array it is given", () => {
    const items = [{ id: "a", isPrivate: true }];
    aiVisibleItems(items);
    expect(items).toHaveLength(1);
  });
});

/**
 * The targeted-review exception (Legal, Contract, and Quality Review since
 * 2026-09): isPrivate is deliberately NOT the gate here — aiConsent is,
 * expressed as "has an aiSummary" since attachment-summary.ts only ever
 * writes one after checking aiConsent. See the doc comment on the function.
 */
describe("aiVisibleAttachmentsForTargetedReview", () => {
  it("drops an attachment with no aiSummary (no consent), private or not", () => {
    const attachments = [
      { id: "no-summary-public", isPrivate: false, aiSummary: null },
      { id: "no-summary-private", isPrivate: true, aiSummary: null },
    ];
    expect(aiVisibleAttachmentsForTargetedReview(attachments)).toEqual([]);
  });

  it("keeps a private attachment that has a summary (consent was given)", () => {
    const attachments = [
      { id: "closed-session-but-consented", isPrivate: true, aiSummary: "A redacted summary." },
    ];
    expect(aiVisibleAttachmentsForTargetedReview(attachments).map((a) => a.id)).toEqual([
      "closed-session-but-consented",
    ]);
  });

  it("keeps a public attachment that has a summary", () => {
    const attachments = [{ id: "public-consented", isPrivate: false, aiSummary: "Summary." }];
    expect(aiVisibleAttachmentsForTargetedReview(attachments).map((a) => a.id)).toEqual([
      "public-consented",
    ]);
  });
});
