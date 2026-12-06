import { describe, expect, it } from "vitest";
import { createMinutesGenerationStreamParser, buildMinutesUserMessage } from "./minutes-shared";
import { FindingScanner } from "./feedback-shared";

function agendaItem(over: Partial<Record<string, unknown>> = {}) {
  return {
    agendaItemId: "item-1",
    sectionTitle: "4. Consent Agenda",
    title: "A. Approval of Minutes",
    timestamp: "00:01:45",
    summary: "Board approved the prior minutes.",
    speakers: ["President Alvarez"],
    keyPoints: [],
    motions: [],
    followUp: [],
    publicComments: [],
    ...over,
  };
}

/** Feed `raw` through the parser in `size`-char chunks, as a stream would. */
function streamThrough(raw: string, size: number) {
  const parser = createMinutesGenerationStreamParser();
  const emitted: ReturnType<typeof parser.push> = [];
  let buffer = "";
  for (let i = 0; i < raw.length; i += size) {
    buffer += raw.slice(i, i + size);
    emitted.push(...parser.push(buffer));
  }
  return emitted;
}

describe("FindingScanner with a custom array key", () => {
  it("scans agendaItems instead of the default findings key", () => {
    const scanner = new FindingScanner("agendaItems");
    const doc = JSON.stringify({ overallSummary: "x", agendaItems: [agendaItem(), agendaItem({ agendaItemId: "item-2" })] });
    expect(scanner.next(doc)).toHaveLength(2);
  });

  it("still defaults to findings when constructed with no key", () => {
    const scanner = new FindingScanner();
    const doc = JSON.stringify({ findings: [{ a: 1 }, { a: 2 }] });
    expect(scanner.next(doc)).toHaveLength(2);
  });
});

describe("createMinutesGenerationStreamParser", () => {
  const doc = JSON.stringify({
    overallSummary: "A short meeting.",
    attendees: { present: [], absent: [], others: [] },
    agendaItems: [
      agendaItem({ agendaItemId: "item-1", title: "A. Approval of Minutes" }),
      agendaItem({ agendaItemId: "item-2", title: "A. Curriculum Adoption" }),
    ],
  });

  it("emits each item exactly once, in order, as its object closes", () => {
    const emitted = streamThrough(doc, 7);
    expect(emitted.map((i) => i.agendaItemId)).toEqual(["item-1", "item-2"]);
  });

  it("emits nothing for a still-open trailing object", () => {
    const truncated = doc.slice(0, doc.indexOf('"title":"A. Curriculum Adoption"') + 5);
    const parser = createMinutesGenerationStreamParser();
    const emitted = parser.push(truncated);
    expect(emitted).toHaveLength(1);
    expect(emitted[0].agendaItemId).toBe("item-1");
  });

  it("rejects an item with no title rather than passing through garbage", () => {
    const parser = createMinutesGenerationStreamParser();
    const withBlank = JSON.stringify({ agendaItems: [agendaItem({ title: "" }), agendaItem({ agendaItemId: "item-2" })] });
    const emitted = parser.push(withBlank);
    expect(emitted).toHaveLength(1);
    expect(emitted[0].agendaItemId).toBe("item-2");
  });

  it("defaults missing optional arrays instead of leaving them undefined", () => {
    const parser = createMinutesGenerationStreamParser();
    const bare = JSON.stringify({ agendaItems: [{ title: "Adjourn" }] });
    const [item] = parser.push(bare);
    expect(item.speakers).toEqual([]);
    expect(item.motions).toEqual([]);
    expect(item.keyPoints).toEqual([]);
    expect(item.followUp).toEqual([]);
    expect(item.publicComments).toEqual([]);
  });
});

describe("buildMinutesUserMessage — agenda context ids", () => {
  const section = {
    id: "sec-consent",
    title: "6. Consent Agenda",
    isPrivate: false,
    items: [
      {
        id: "item-minutes",
        title: "A. Approval of Minutes",
        description: "",
        recommendedAction: "I move to approve the minutes.",
        recommendedActionType: "MOTION",
        attachments: [],
      },
    ],
  };
  const base = {
    meetingTitle: "Regular Board Meeting",
    date: "2026-10-18",
    type: "REGULAR",
    transcript: { text: "some words" },
    detailLevel: "summary" as const,
  };

  it("emits the section uuid alongside the title", () => {
    const msg = buildMinutesUserMessage({ ...base, sections: [section] });
    expect(msg).toContain("## [sec-consent] 6. Consent Agenda");
  });

  it("still emits item ids", () => {
    const msg = buildMinutesUserMessage({ ...base, sections: [section] });
    expect(msg).toContain("[item-minutes] A. Approval of Minutes");
  });

  it("omits the prefix cleanly when a caller has no section id", () => {
    const { id: _id, ...noId } = section;
    const msg = buildMinutesUserMessage({ ...base, sections: [noId] });
    expect(msg).toContain("## 6. Consent Agenda");
    expect(msg).not.toContain("## [");
  });

  it("never emits a private section's id", () => {
    const msg = buildMinutesUserMessage({
      ...base,
      sections: [{ ...section, id: "sec-closed", isPrivate: true }],
    });
    expect(msg).not.toContain("sec-closed");
  });
});
