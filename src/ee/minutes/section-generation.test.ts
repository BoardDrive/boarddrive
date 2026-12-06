import { describe, it, expect } from "vitest";
import { normalizeSectionTitle, filterToSection, generateSectionMinutes } from "./section-generation";
import type { MinutesAgendaItem, SummarySection } from "@/ee/ai";

function item(overrides: Partial<MinutesAgendaItem> & { title: string }): MinutesAgendaItem {
  return {
    summary: "",
    speakers: [],
    keyPoints: [],
    motions: [],
    followUp: [],
    publicComments: [],
    ...overrides,
  };
}

describe("normalizeSectionTitle", () => {
  it("strips the printed numbering the model drops when it echoes a title", () => {
    expect(normalizeSectionTitle("4. Consent Agenda")).toBe("consent agenda");
    expect(normalizeSectionTitle("Consent Agenda")).toBe("consent agenda");
  });

  it("is case-insensitive and trims whitespace", () => {
    expect(normalizeSectionTitle("  5. Discussion Items  ")).toBe("discussion items");
    expect(normalizeSectionTitle("DISCUSSION ITEMS")).toBe("discussion items");
  });
});

describe("filterToSection", () => {
  const discussionItems: SummarySection = {
    title: "5. Discussion Items",
    isPrivate: false,
    items: [
      {
        id: "item-algebra",
        title: "A. Curriculum Adoption — Algebra II Textbook",
        description: "",
        recommendedAction: "",
        attachments: [],
      },
    ],
  };

  it("keeps an item whose agendaItemId matches a known item in the section", () => {
    const items = [item({ agendaItemId: "item-algebra", title: "Algebra II", sectionTitle: "5. Discussion Items" })];
    const { kept, discarded } = filterToSection(items, discussionItems);
    expect(kept).toHaveLength(1);
    expect(discarded).toHaveLength(0);
  });

  it("keeps a section-level item (no agendaItemId) whose title matches after normalizing", () => {
    const pledge: SummarySection = { title: "2. Pledge of Allegiance", isPrivate: false, items: [] };
    const items = [item({ title: "Pledge of Allegiance", sectionTitle: "Pledge of Allegiance" })];
    const { kept, discarded } = filterToSection(items, pledge);
    expect(kept).toHaveLength(1);
    expect(discarded).toHaveLength(0);
  });

  it("discards an item whose agendaItemId belongs to another PLACED section", () => {
    const consentAgenda: SummarySection = {
      title: "4. Consent Agenda",
      isPrivate: false,
      items: [{ id: "item-from-consent-agenda", title: "A. Approval of Minutes", description: "", recommendedAction: "", attachments: [] }],
    };
    const items = [item({ agendaItemId: "item-from-consent-agenda", title: "Approval of Minutes", sectionTitle: "4. Consent Agenda" })];
    const { kept, discarded } = filterToSection(items, discussionItems, [consentAgenda]);
    expect(kept).toHaveLength(0);
    expect(discarded).toHaveLength(1);
  });

  it("discards spillover from placed neighbours — the observed shape", () => {
    // Reproduces what a real "Discussion Items" window returned: the real
    // item, plus a neighbour's vote absorbed by window padding, plus another
    // neighbour's adjournment absorbed the same way. Both neighbours were
    // PLACED, so both generate that content in their own calls.
    const placed: SummarySection[] = [
      { title: "4. Consent Agenda", isPrivate: false, items: [] },
      { title: "7. Adjournment", isPrivate: false, items: [] },
    ];
    const items = [
      item({ title: "Approval of Minutes", sectionTitle: "Consent Agenda" }),
      item({ agendaItemId: "item-algebra", title: "Curriculum Adoption — Algebra II Textbook", sectionTitle: "5. Discussion Items" }),
      item({ title: "Adjournment", sectionTitle: "Adjournment" }),
    ];
    const { kept, discarded } = filterToSection(items, discussionItems, placed);
    expect(kept).toHaveLength(1);
    expect(kept[0].agendaItemId).toBe("item-algebra");
    expect(discarded).toHaveLength(2);
    expect(discarded.map((d) => d.sectionTitle)).toEqual(["Consent Agenda", "Adjournment"]);
  });

  it("KEEPS content from an UNPLACED section — it has no other call to land in", () => {
    // "3. Reports" was left unplaced by the alignment, so its time was
    // absorbed into this window and this is the only call that will ever see
    // it. The old ownership rule dropped it here and lost it entirely.
    const placed: SummarySection[] = [{ title: "4. Consent Agenda", isPrivate: false, items: [] }];
    const items = [item({ title: "Superintendent's Report", sectionTitle: "3. Reports" })];
    const { kept, discarded } = filterToSection(items, discussionItems, placed);
    expect(kept).toHaveLength(1);
    expect(discarded).toHaveLength(0);
  });

  it("matches on sectionId even when the model rewrote the title", () => {
    const withId: SummarySection = { ...discussionItems, id: "sec-discussion" };
    // Title is not just renumbered, it is a different string entirely — the
    // fallback could not match this, sectionId can.
    const items = [item({ sectionId: "sec-discussion", title: "Calendar talk", sectionTitle: "Items for Discussion" })];
    const { kept, discarded } = filterToSection(items, withId, []);
    expect(kept).toHaveLength(1);
    expect(discarded).toHaveLength(0);
  });

  it("discards by sectionId when it names another placed section", () => {
    const withId: SummarySection = { ...discussionItems, id: "sec-discussion" };
    const consent: SummarySection = { id: "sec-consent", title: "6. Consent Agenda", isPrivate: false, items: [] };
    const items = [item({ sectionId: "sec-consent", title: "Approval of Minutes", sectionTitle: "Consent Agenda" })];
    const { kept, discarded } = filterToSection(items, withId, [consent]);
    expect(kept).toHaveLength(0);
    expect(discarded).toHaveLength(1);
  });

  it("keeps sectionId content from an UNPLACED section — no other call covers it", () => {
    const withId: SummarySection = { ...discussionItems, id: "sec-discussion" };
    const consent: SummarySection = { id: "sec-consent", title: "6. Consent Agenda", isPrivate: false, items: [] };
    // sec-reports was never placed, so it is not in otherPlacedSections.
    const items = [item({ sectionId: "sec-reports", title: "Superintendent's Report", sectionTitle: "Reports" })];
    const { kept, discarded } = filterToSection(items, withId, [consent]);
    expect(kept).toHaveLength(1);
    expect(discarded).toHaveLength(0);
  });

  it("prefers agendaItemId over sectionId when both are present", () => {
    const withId: SummarySection = { ...discussionItems, id: "sec-discussion" };
    const consent: SummarySection = {
      id: "sec-consent",
      title: "6. Consent Agenda",
      isPrivate: false,
      items: [{ id: "item-consent", title: "A. Minutes", description: "", recommendedAction: "", attachments: [] }],
    };
    // Item id says consent, section id says this section. The item id is the
    // more specific claim and consent will generate it itself.
    const items = [item({ agendaItemId: "item-consent", sectionId: "sec-discussion", title: "Minutes" })];
    const { kept, discarded } = filterToSection(items, withId, [consent]);
    expect(kept).toHaveLength(0);
    expect(discarded).toHaveLength(1);
  });

  it("keeps unrecognisable content rather than destroying it", () => {
    const items = [item({ title: "Something the model invented", sectionTitle: "Nowhere" })];
    const { kept } = filterToSection(items, discussionItems, []);
    expect(kept).toHaveLength(1);
  });

  it("with no placed neighbours given, nothing is double-counted so nothing is dropped", () => {
    const items = [
      item({ title: "Approval of Minutes", sectionTitle: "Consent Agenda" }),
      item({ agendaItemId: "item-algebra", title: "Algebra II", sectionTitle: "5. Discussion Items" }),
    ];
    const { kept, discarded } = filterToSection(items, discussionItems);
    expect(kept).toHaveLength(2);
    expect(discarded).toHaveLength(0);
  });
});

describe("generateSectionMinutes", () => {
  it("throws rather than call the model with an empty window", async () => {
    const section: SummarySection = { title: "6. Action Items", isPrivate: false, items: [] };
    await expect(
      generateSectionMinutes({
        meetingTitle: "Special Board Meeting",
        date: "2026-09-27",
        type: "REGULAR",
        section,
        window: { startMs: 1_000_000, endMs: 1_010_000 },
        segments: [{ start: 0, end: 30, text: "nothing in range" }],
        detailLevel: "summary",
      })
    ).rejects.toThrow(/no transcript segments/);
  });
});
