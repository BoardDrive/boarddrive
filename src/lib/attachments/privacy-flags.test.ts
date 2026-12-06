import { describe, expect, it } from "vitest";
import { privacyFlagsFor, type PrivacyGraphSection } from "./privacy-flags";

type Att = PrivacyGraphSection["items"][number]["attachments"][number];

const att = (over: Partial<Att> = {}): Att => ({
  id: "a1",
  fileName: "Report.pdf",
  mimeType: "application/pdf",
  isPrivate: false,
  hasFile: true,
  privacyLevel: "high",
  privacyReasons: ["Looks like a student record (names the person)"],
  privacyAcknowledgedAt: null,
  ...over,
});

const graph = (
  attachments: Att[],
  opts: { sectionPrivate?: boolean; itemPrivate?: boolean } = {}
): PrivacyGraphSection[] => [
  {
    id: "s1",
    title: "Action Items",
    isPrivate: opts.sectionPrivate ?? false,
    items: [{ id: "i1", title: "Student discipline", isPrivate: opts.itemPrivate ?? false, attachments }],
  },
];

describe("privacyFlagsFor", () => {
  it("flags a public file the check found, naming where it sits and why", () => {
    expect(privacyFlagsFor(graph([att()]))).toEqual({
      flags: [
        {
          attachmentId: "a1",
          fileName: "Report.pdf",
          mimeType: "application/pdf",
          sectionId: "s1",
          itemId: "i1",
          itemTitle: "Student discipline",
          sectionTitle: "Action Items",
          level: "high",
          reasons: ["Looks like a student record (names the person)"],
        },
      ],
      unchecked: 0,
    });
  });

  it("flags every level that is not a clean answer — including a check still running", () => {
    for (const level of ["high", "review", "unknown", "pending"]) {
      expect(privacyFlagsFor(graph([att({ privacyLevel: level })])).flags, level).toHaveLength(1);
    }
    const pending = privacyFlagsFor(graph([att({ privacyLevel: "pending", privacyReasons: null })]));
    expect(pending.flags[0].reasons[0]).toMatch(/still being checked/i);
  });

  it("does not flag a clean answer", () => {
    expect(privacyFlagsFor(graph([att({ privacyLevel: "low" })])).flags).toEqual([]);
  });

  it("counts never-checked files without flagging them", () => {
    expect(privacyFlagsFor(graph([att({ privacyLevel: null }), att({ id: "a2", privacyLevel: null })]))).toEqual({
      flags: [],
      unchecked: 2,
    });
  });

  it("leaves out anything that is not public: a private file, item or section", () => {
    expect(privacyFlagsFor(graph([att({ isPrivate: true })])).flags).toEqual([]);
    expect(privacyFlagsFor(graph([att()], { itemPrivate: true })).flags).toEqual([]);
    expect(privacyFlagsFor(graph([att()], { sectionPrivate: true })).flags).toEqual([]);
    // Nor are they counted as unchecked: they are not going out.
    expect(privacyFlagsFor(graph([att({ privacyLevel: null })], { sectionPrivate: true })).unchecked).toBe(0);
  });

  it("leaves out links and pasted HTML, which have no file to check", () => {
    expect(privacyFlagsFor(graph([att({ hasFile: false }), att({ id: "a2", hasFile: false, privacyLevel: null })]))).toEqual({
      flags: [],
      unchecked: 0,
    });
  });

  it("stops flagging a file once someone has acknowledged it", () => {
    expect(privacyFlagsFor(graph([att({ privacyAcknowledgedAt: new Date() })])).flags).toEqual([]);
  });
});
