import { describe, expect, it, vi } from "vitest";

// buildFeedbackContext redacts each attachment fileName through redactPii,
// which is in-process but needs settings + a tenant DB (see the same note on
// fakeRedact in filename.test.ts) — stub it so this stays a pure unit test of
// prompt-building, not a DB integration test.
vi.mock("@/lib/privacy/redact", () => ({
  redactPii: async (text: string) => text,
}));

const { buildFeedbackContext } = await import("./feedback-shared");
const { aiVisibleAttachmentsForTargetedReview, reviewAttachmentAccess } = await import("@/lib/ai-privacy");
import type { FeedbackAttachment, FeedbackSection } from "./feedback-shared";

/**
 * Quality Review moved into the "targeted item review" exemption tier
 * (2026-09) — see the comment on `loadMeetingForFeedback` in
 * `src/ee/workflows/meeting-feedback.ts` and the module doc in
 * `src/lib/ai-privacy.ts`. This pins the resulting prompt-building behavior:
 * a private section/item's content now reaches the prompt in full, while
 * attachments are still gated on their own aiConsent (via
 * aiVisibleAttachmentsForTargetedReview), independent of isPrivate.
 */
describe("buildFeedbackContext (Quality Review's targeted-review scope)", () => {
  it("includes a fully-private section and a private item inside a public section in full", async () => {
    const sections: FeedbackSection[] = [
      {
        id: "sec-closed",
        title: "Closed Session",
        isPrivate: true,
        items: [
          {
            id: "item-personnel",
            title: "Personnel Matter",
            description: "Discussion of a specific employee's discipline record.",
            recommendedAction: "Approve termination effective immediately.",
            isPrivate: true,
            aiSummary: null,
            itemSummary: null,
            attachments: [],
          },
        ],
      },
      {
        id: "sec-public",
        title: "Consent Agenda",
        isPrivate: false,
        items: [
          {
            id: "item-optics-private",
            title: "Student Placement Review",
            description: "Board-only for optics, not closed session material.",
            recommendedAction: "Note and file.",
            isPrivate: true,
            aiSummary: null,
            itemSummary: null,
            attachments: [],
          },
        ],
      },
    ];

    const text = await buildFeedbackContext("Board Meeting", "2026-09-17", "Regular", sections);

    // Rule 1 (private section) — no longer applies to Quality Review.
    expect(text).toContain("Closed Session");
    expect(text).toContain("Discussion of a specific employee's discipline record.");
    expect(text).toContain("[sectionId=sec-closed]");

    // Rule 2 (private item in a public section) — no longer applies either.
    expect(text).toContain("Student Placement Review");
    expect(text).toContain("Board-only for optics, not closed session material.");
    expect(text).toContain("[itemId=item-optics-private]");

    // Both are flagged PRIVATE inline rather than silently included.
    expect(text).toContain("Closed Session (PRIVATE)");
    expect(text).toContain("Student Placement Review (PRIVATE)");
  });

  it("withholds an unconsented attachment's name and description, but still says it exists", async () => {
    const rawAttachments = [
      { fileName: "unconsented-discipline-packet.pdf", description: "Marcus referral packet", isPrivate: true, aiConsent: false, aiSummary: null },
      { fileName: "consented-real-estate-memo.pdf", description: null, isPrivate: true, aiConsent: true, aiSummary: "A memo about a parcel acquisition." },
    ];
    const attachments: FeedbackAttachment[] = rawAttachments.map((a) =>
      reviewAttachmentAccess(a) === "shared"
        ? { access: "shared", fileName: a.fileName, description: a.description, aiSummary: a.aiSummary }
        : { access: "withheld", hasDescription: !!a.description }
    );

    const sections: FeedbackSection[] = [
      {
        id: "sec-public",
        title: "New Business",
        isPrivate: false,
        items: [
          {
            id: "item-with-attachments",
            title: "Property Acquisition",
            description: "Routine item.",
            recommendedAction: "Approve.",
            isPrivate: false,
            aiSummary: null,
            itemSummary: null,
            attachments,
          },
        ],
      },
    ];

    const text = await buildFeedbackContext("Board Meeting", "2026-09-17", "Regular", sections);

    // Not consented — neither the filename nor the description reaches the prompt.
    expect(text).not.toContain("unconsented-discipline-packet.pdf");
    expect(text).not.toContain("Marcus referral packet");
    // ...but the model is told an attachment is there, so it does not report the
    // item as having none.
    expect(text).toContain("attachment present; withheld from AI review");
    expect(text).toContain("Written description: yes");
    // (Anchored to the line start: the preamble quotes this string to explain it.)
    expect(text).not.toMatch(/^Attachments: \(none\)$/m);

    // Consented — reaches the prompt with its summary, despite being private.
    expect(text).toContain("consented-real-estate-memo.pdf");
    expect(text).toContain("A memo about a parcel acquisition.");
  });

  it("classifies consent the way the old filter did, plus consented-but-unsummarized", () => {
    // Everything the old filter let through is still shared.
    expect(reviewAttachmentAccess({ aiConsent: true, aiSummary: "s" })).toBe("shared");
    expect(reviewAttachmentAccess({ aiConsent: false, aiSummary: "s" })).toBe("shared");
    // Newly visible: consent given, summary not written yet.
    expect(reviewAttachmentAccess({ aiConsent: true, aiSummary: null })).toBe("shared");
    // No consent, no summary: withheld.
    expect(reviewAttachmentAccess({ aiConsent: false, aiSummary: null })).toBe("withheld");
    // Never narrower than the old filter.
    for (const a of [
      { aiConsent: true, aiSummary: "s" },
      { aiConsent: false, aiSummary: "s" },
      { aiConsent: true, aiSummary: null },
      { aiConsent: false, aiSummary: null },
    ]) {
      if (aiVisibleAttachmentsForTargetedReview([a]).length === 1) {
        expect(reviewAttachmentAccess(a)).toBe("shared");
      }
    }
  });

  it("tells the model a consented attachment's contents were not read when no summary exists", async () => {
    const sections: FeedbackSection[] = [
      {
        id: "sec",
        title: "New Business",
        isPrivate: false,
        items: [
          {
            id: "item",
            title: "Contract",
            description: "",
            recommendedAction: "Approve.",
            isPrivate: false,
            aiSummary: null,
            itemSummary: null,
            attachments: [
              { access: "shared", fileName: "vendor-agreement.pdf", description: "Renewal terms", aiSummary: null },
            ],
          },
        ],
      },
    ];

    const text = await buildFeedbackContext("Board Meeting", "2026-09-17", "Regular", sections);

    expect(text).toContain("vendor-agreement.pdf");
    expect(text).toContain("Description: Renewal terms");
    expect(text).toContain("AI Summary [not shown to the public]: (not available");
  });

  it("public item with no private content is unaffected and unflagged", async () => {
    const sections: FeedbackSection[] = [
      {
        id: "sec-public",
        title: "Routine Business",
        isPrivate: false,
        items: [
          {
            id: "item-routine",
            title: "Approve Minutes",
            description: "Approve minutes from the prior meeting.",
            recommendedAction: "Approve.",
            isPrivate: false,
            aiSummary: null,
            itemSummary: null,
            attachments: [],
          },
        ],
      },
    ];

    const text = await buildFeedbackContext("Board Meeting", "2026-09-17", "Regular", sections);

    expect(text).toContain("Routine Business");
    expect(text).not.toContain("Routine Business (PRIVATE)");
    expect(text).toContain("Approve Minutes");
    expect(text).not.toContain("Approve Minutes (PRIVATE)");
  });
});

describe("buildFeedbackContext prior meetings", () => {
  const prior = [
    {
      title: "August Regular Meeting",
      date: "2026-08-20",
      sections: [
        {
          title: "Consent Agenda",
          isPrivate: false,
          items: [
            { title: "Field Trip: Science Museum", recommendedAction: "Approve the field trip", isPrivate: false },
          ],
        },
        {
          title: "Closed Session",
          isPrivate: true,
          items: [{ title: "Personnel", recommendedAction: "", isPrivate: true }],
        },
      ],
    },
  ];

  it("adds titles, closed session and recommended actions as precedent, with the compliance carve-out", async () => {
    const text = await buildFeedbackContext("Board Meeting", "2026-09-17", "Regular", [], prior);
    expect(text).toContain("<prior_meetings>");
    expect(text).toContain("August Regular Meeting (2026-08-20)");
    expect(text).toContain("Field Trip: Science Museum | Recommended Action: Approve the field trip");
    expect(text).toContain("Closed Session (PRIVATE)");
    expect(text).toContain("Precedent never excuses a legal");
  });

  it("is absent when there are no earlier meetings", async () => {
    const text = await buildFeedbackContext("Board Meeting", "2026-09-17", "Regular", []);
    expect(text).not.toContain("prior_meetings");
  });
});

describe("finding quotes", () => {
  const base = { severity: "warning", category: "clarity", title: "Vague", detail: "d", scope: { itemId: "i1" } };

  it("keeps a short quote naming a known field, for any category", async () => {
    const { parseFeedback } = await import("./feedback-shared");
    const out = parseFeedback(
      JSON.stringify({ summary: "s", findings: [{ ...base, quote: { field: "description", text: " the thing " } }] })
    );
    expect(out?.findings[0]?.quote).toEqual({ field: "description", text: "the thing" });
  });

  it("drops a quote that is oversized, has an unknown field, or has no item to point at", async () => {
    const { parseFeedback } = await import("./feedback-shared");
    const out = parseFeedback(
      JSON.stringify({
        summary: "s",
        findings: [
          { ...base, quote: { field: "description", text: "x".repeat(301) } },
          { ...base, quote: { field: "nope", text: "ok" } },
          { ...base, scope: { sectionId: "s1" }, quote: { field: "title", text: "ok" } },
        ],
      })
    );
    expect(out?.findings.map((f) => f.quote)).toEqual([undefined, undefined, undefined]);
  });
});
