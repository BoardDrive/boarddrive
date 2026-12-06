import { describe, expect, it } from "vitest";
import {
  agendaPdfFileName,
  buildAgendaModel,
  openSessionOnly,
  type AgendaModelInput,
} from "./agenda-model";
import { htmlToRunLines } from "./toc-generator";

/**
 * Redaction, mostly.
 *
 * The public agenda and the copy saved into a district's Drive are now the same
 * document from the same function, so anything this gets wrong is wrong in a
 * file sitting in a shared folder. The private-content cases are the ones worth
 * having.
 */

function meeting(overrides: Partial<AgendaModelInput> = {}): AgendaModelInput {
  return {
    title: "Regular Meeting",
    type: "REGULAR",
    date: "2026-08-15",
    time: "7:00 PM",
    location: "District Office",
    sections: [],
    ...overrides,
  };
}

function section(overrides = {}) {
  return {
    title: "Business",
    isPrivate: false,
    motion: null,
    description: null,
    descriptionIsPrivate: false,
    items: [],
    ...overrides,
  };
}

function item(overrides = {}) {
  return {
    title: "Budget",
    status: "DRAFT",
    isPrivate: false,
    description: null,
    recommendedAction: null,
    attachments: [],
    ...overrides,
  };
}

const opts = { districtName: "Example CUSD 1", boardVersion: false };

describe("public agenda", () => {
  it("keeps a private section's title but none of its items", () => {
    // The public is told business exists without being told what it is.
    const m = meeting({
      sections: [section({ isPrivate: true, items: [item({ title: "Superintendent contract" })] })],
    });
    const { tocSections } = buildAgendaModel(m, opts);
    expect(tocSections[0].title).toBe("Business");
    expect(tocSections[0].items).toEqual([]);
  });

  it("keeps a private item's title but none of its content", () => {
    const m = meeting({
      sections: [
        section({
          items: [
            item({
              isPrivate: true,
              description: "Sensitive",
              recommendedAction: "Approve",
              attachments: [
                { fileName: "personnel.pdf", description: null, isPrivate: true, mimeType: "application/pdf" },
              ],
            }),
          ],
        }),
      ],
    });
    const [s] = buildAgendaModel(m, opts).tocSections;
    expect(s.items[0].title).toBe("Budget");
    expect(s.items[0].description).toBeUndefined();
    expect(s.items[0].recommendedAction).toBeUndefined();
    expect(s.items[0].attachmentCount).toBe(0);
  });

  it("hides a private attachment on an otherwise public item", () => {
    const m = meeting({
      sections: [
        section({
          items: [
            item({
              attachments: [
                { fileName: "public.pdf", description: null, isPrivate: false, mimeType: "application/pdf" },
                { fileName: "private.pdf", description: null, isPrivate: true, mimeType: "application/pdf" },
              ],
            }),
          ],
        }),
      ],
    });
    expect(buildAgendaModel(m, opts).tocSections[0].items[0].attachmentCount).toBe(1);
  });

  it("hides a section description marked private", () => {
    const m = meeting({
      sections: [section({ description: "Internal note", descriptionIsPrivate: true })],
    });
    expect(buildAgendaModel(m, opts).tocSections[0].description).toBeUndefined();
  });

  it("never counts HTML pastes, which have no PDF representation", () => {
    const m = meeting({
      sections: [
        section({
          items: [
            item({
              attachments: [
                { fileName: "pasted", description: null, isPrivate: false, mimeType: "text/html-snippet" },
              ],
            }),
          ],
        }),
      ],
    });
    expect(buildAgendaModel(m, opts).tocSections[0].items[0].attachmentCount).toBe(0);
  });
});

describe("board agenda", () => {
  const boardOpts = { ...opts, boardVersion: true };

  it("shows what the public version hides", () => {
    const m = meeting({
      sections: [
        section({
          isPrivate: true,
          items: [item({ isPrivate: true, description: "<p>Sensitive</p>", recommendedAction: "Approve" })],
        }),
      ],
    });
    const [s] = buildAgendaModel(m, boardOpts).tocSections;
    expect(s.items).toHaveLength(1);
    expect(s.items[0].description).toBe("<p>Sensitive</p>");
    expect(s.items[0].recommendedAction).toBe("Approve");
  });

  it("passes item description HTML through so tables survive", () => {
    const m = meeting({
      sections: [section({ items: [item({ description: "<table><tr><td>x</td></tr></table>" })] })],
    });
    expect(buildAgendaModel(m, boardOpts).tocSections[0].items[0].description).toContain("<table>");
  });

  it("keeps a multi-line section motion on separate lines in the board version", () => {
    // Generated consent motions are stored as one <p> per line. Flattening to
    // plain text before the board generator re-parsed it merged them into one
    // paragraph.
    const motion = "<p>I move to approve the consent agenda:</p><p>1. Minutes</p><p>2. Bills</p>";
    const m = meeting({ sections: [section({ motion, description: "<p>A</p><p>B</p>" })] });
    const [s] = buildAgendaModel(m, boardOpts).tocSections;
    expect(htmlToRunLines(s.motion).map((l) => l.runs.map((r) => r.text).join(""))).toEqual([
      "I move to approve the consent agenda:",
      "1. Minutes",
      "2. Bills",
    ]);
    expect(htmlToRunLines(s.description)).toHaveLength(2);
  });

  it("includes private notes on the board version only", () => {
    const m = meeting({
      sections: [section({ items: [item({ aiSummary: "<p>Board-only context</p>" })] })],
    });
    expect(buildAgendaModel(m, boardOpts).tocSections[0].items[0].privateNote).toBe(
      "<p>Board-only context</p>",
    );
    expect(buildAgendaModel(m, opts).tocSections[0].items[0].privateNote).toBeUndefined();
  });
});

describe("meeting info", () => {
  it("carries the district name and a readable type", () => {
    const { meetingInfo } = buildAgendaModel(meeting(), opts);
    expect(meetingInfo.districtName).toBe("Example CUSD 1");
    expect(meetingInfo.title).toBe("Regular Meeting");
  });

  it("tolerates a missing time and location", () => {
    const { meetingInfo } = buildAgendaModel(meeting({ time: null, location: null }), opts);
    expect(meetingInfo.time).toBe("");
    expect(meetingInfo.location).toBe("");
  });
});

describe("file name", () => {
  it("is stable, so republishing overwrites rather than accumulating", () => {
    const m = { date: "2026-08-15", title: "Regular Meeting" };
    expect(agendaPdfFileName(m, false)).toBe("2026-08-15-Regular-Meeting-Agenda.pdf");
    expect(agendaPdfFileName(m, false)).toBe(agendaPdfFileName(m, false));
  });

  it("distinguishes the board version", () => {
    expect(agendaPdfFileName({ date: "2026-08-15", title: "Regular" }, true)).toContain("Board-Agenda");
  });
});

describe("openSessionOnly (emailed board agenda)", () => {
  const input = meeting({
    sections: [
      section({
        title: "Business",
        description: "<p>Staff-only framing</p>",
        descriptionIsPrivate: true,
        items: [
          item({
            title: "Budget",
            description: "<p>FY27 budget</p>",
            aiSummary: "<p>Superintendent wants this tabled</p>",
            attachments: [
              { fileName: "budget.pdf", description: null, isPrivate: false, mimeType: "application/pdf" },
              { fileName: "salary-detail.pdf", description: null, isPrivate: true, mimeType: "application/pdf" },
            ],
          }),
          item({
            title: "Personnel matter",
            isPrivate: true,
            description: "<p>Named employee</p>",
            recommendedAction: "Dismiss",
            aiSummary: "<p>Note</p>",
            attachments: [
              { fileName: "file.pdf", description: null, isPrivate: false, mimeType: "application/pdf" },
            ],
          }),
        ],
      }),
      section({
        title: "Closed Session",
        isPrivate: true,
        motion: "<p>Move to closed session</p>",
        description: "<p>Litigation</p>",
        items: [item({ title: "Student discipline", description: "<p>Student name</p>" })],
      }),
    ],
  });
  const out = openSessionOnly(input);
  const serialized = JSON.stringify(
    buildAgendaModel(out, { districtName: "D", boardVersion: true })
  );

  it("keeps board detail on open-session items", () => {
    expect(serialized).toContain("FY27 budget");
    expect(serialized).toContain("budget.pdf");
  });

  it("drops every staff Private note", () => {
    expect(serialized).not.toContain("tabled");
    expect(out.sections[0].items.every((i) => i.aiSummary === null)).toBe(true);
  });

  it("drops private attachments and private section descriptions", () => {
    expect(serialized).not.toContain("salary-detail.pdf");
    expect(serialized).not.toContain("Staff-only framing");
  });

  it("keeps closed-session titles but nothing under them", () => {
    expect(serialized).toContain("Closed Session");
    expect(serialized).toContain("Personnel matter");
    expect(serialized).not.toContain("Named employee");
    expect(serialized).not.toContain("Dismiss");
    expect(serialized).not.toContain("Student discipline");
    expect(serialized).not.toContain("Litigation");
    expect(serialized).not.toContain("closed session</");
  });

  it("does not mutate the input", () => {
    expect(input.sections[1].items).toHaveLength(1);
    expect(input.sections[0].items[0].aiSummary).toContain("tabled");
  });
});
