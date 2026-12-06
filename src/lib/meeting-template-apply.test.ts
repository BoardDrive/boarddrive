import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Template, TemplateItem, TemplateSection } from "@/lib/types";
import type { TenantDatabase } from "@/lib/db/tenant-db";

const { getTemplate, resolveTemplateForType, renumberMeetingSections, renumberSectionItems } =
  vi.hoisted(() => ({
    getTemplate: vi.fn(),
    resolveTemplateForType: vi.fn(),
    renumberMeetingSections: vi.fn(),
    renumberSectionItems: vi.fn(),
  }));

vi.mock("@/lib/templates", () => ({ getTemplate, resolveTemplateForType }));
vi.mock("@/lib/db/agenda-renumber", () => ({ renumberMeetingSections, renumberSectionItems }));

import { sections, agendaItems } from "@/lib/db/schema";
import { applyTemplateToMeeting } from "./meeting-template-apply";

type Row = Record<string, unknown>;

/**
 * A stand-in for the tenant DB that records every insert in order, plus the
 * renumber calls, so a test can read back exactly what was written and when.
 */
function fakeDb() {
  const log: Array<{ op: string; table?: unknown; values?: unknown; id?: string }> = [];
  let nextSection = 0;
  let inTransaction = false;
  const tx = {
    insert(table: unknown) {
      return {
        values(values: Row | Row[]) {
          if (!inTransaction) throw new Error("insert outside the transaction");
          log.push({ op: "insert", table, values });
          const done = Promise.resolve();
          return Object.assign(done, {
            returning: async () => {
              const id = `sec-${++nextSection}`;
              return [{ ...(values as Row), id }];
            },
          });
        },
      };
    },
  };
  renumberSectionItems.mockImplementation(async (_tx: unknown, id: string) => {
    log.push({ op: "renumberItems", id });
  });
  renumberMeetingSections.mockImplementation(async (_tx: unknown, id: string) => {
    log.push({ op: "renumberSections", id });
  });
  const db = {
    transaction: vi.fn(async (fn: (t: typeof tx) => Promise<void>) => {
      inTransaction = true;
      try {
        await fn(tx);
      } finally {
        inTransaction = false;
      }
    }),
  };
  return { db: db as unknown as TenantDatabase, log, transaction: db.transaction };
}

function item(over: Partial<TemplateItem> = {}): TemplateItem {
  return {
    id: "ti",
    sectionId: "ts",
    title: "Approve the consent agenda",
    description: "",
    recommendedAction: "",
    recommendedActionType: "MOTION",
    sortOrder: 0,
    isPrivate: false,
    ...over,
  };
}

function section(over: Partial<TemplateSection> = {}): TemplateSection {
  return {
    id: "ts",
    templateId: "tpl-1",
    title: "Call to Order",
    description: null,
    motion: null,
    sortOrder: 0,
    isPrivate: false,
    items: [],
    ...over,
  };
}

function template(sectionsList: TemplateSection[]): Template {
  return {
    id: "tpl-1",
    name: "Regular Board Meeting",
    meetingType: null,
    isDefault: true,
    sortOrder: 0,
    sections: sectionsList,
  };
}

const ARGS = { meetingId: "m-1", meetingType: "REGULAR" as const, createdBy: "u-1" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("applyTemplateToMeeting — which template", () => {
  it("uses the named template when templateId is given, never the type default", async () => {
    getTemplate.mockResolvedValue(template([]));
    const { db } = fakeDb();
    await applyTemplateToMeeting(db, { ...ARGS, templateId: "tpl-9" });
    expect(getTemplate).toHaveBeenCalledWith("tpl-9");
    expect(resolveTemplateForType).not.toHaveBeenCalled();
  });

  it("falls back to the template resolved for the meeting's type (the ★ default)", async () => {
    resolveTemplateForType.mockResolvedValue(template([]));
    const { db } = fakeDb();
    await applyTemplateToMeeting(db, ARGS);
    expect(resolveTemplateForType).toHaveBeenCalledWith("REGULAR");
    expect(getTemplate).not.toHaveBeenCalled();
  });

  it("writes nothing and reports zero counts when no template resolves", async () => {
    resolveTemplateForType.mockResolvedValue(null);
    const { db, log, transaction } = fakeDb();
    const result = await applyTemplateToMeeting(db, ARGS);
    expect(result).toEqual({ sectionsCreated: 0, itemsCreated: 0 });
    expect(transaction).not.toHaveBeenCalled();
    expect(log).toEqual([]);
  });

  it("does not fall back to the default when a named template is missing", async () => {
    getTemplate.mockResolvedValue(null);
    resolveTemplateForType.mockResolvedValue(template([section()]));
    const { db, log } = fakeDb();
    const result = await applyTemplateToMeeting(db, { ...ARGS, templateId: "gone" });
    expect(result).toEqual({ sectionsCreated: 0, itemsCreated: 0 });
    expect(resolveTemplateForType).not.toHaveBeenCalled();
    expect(log).toEqual([]);
  });
});

describe("applyTemplateToMeeting — what gets written", () => {
  it("inserts sections in template order with distinct placeholder sortOrders", async () => {
    resolveTemplateForType.mockResolvedValue(
      template([
        section({ title: "Call to Order" }),
        section({ title: "Public Comment" }),
        section({ title: "Adjournment" }),
      ]),
    );
    const { db, log } = fakeDb();
    await applyTemplateToMeeting(db, ARGS);
    const inserted = log
      .filter((e) => e.op === "insert" && e.table === sections)
      .map((e) => e.values as Row);
    expect(inserted.map((s) => [s.title, s.sortOrder, s.meetingId])).toEqual([
      ["Call to Order", 0, "m-1"],
      ["Public Comment", 1, "m-1"],
      ["Adjournment", 2, "m-1"],
    ]);
  });

  it("strips a stored number or letter prefix so the renumber pass doesn't double it", async () => {
    resolveTemplateForType.mockResolvedValue(
      template([
        section({
          title: "3. Consent Agenda",
          items: [item({ title: "A. Approve minutes" }), item({ title: "3.2 Approve bills" })],
        }),
      ]),
    );
    const { db, log } = fakeDb();
    await applyTemplateToMeeting(db, ARGS);
    const sec = log.find((e) => e.table === sections)!.values as Row;
    const items = log.find((e) => e.table === agendaItems)!.values as Row[];
    expect(sec.title).toBe("Consent Agenda");
    expect(items.map((i) => i.title)).toEqual(["Approve minutes", "Approve bills"]);
  });

  it("carries privacy, description and motion, defaulting blanks to empty strings", async () => {
    resolveTemplateForType.mockResolvedValue(
      template([
        section({ title: "Closed Session", isPrivate: true, description: "Per 5 ILCS 120/2(c)(1)", motion: "Move to enter closed session" }),
        section({ title: "Open Session", description: null, motion: null }),
      ]),
    );
    const { db, log } = fakeDb();
    await applyTemplateToMeeting(db, ARGS);
    const [closed, open] = log.filter((e) => e.table === sections).map((e) => e.values as Row);
    expect(closed).toMatchObject({
      isPrivate: true,
      description: "Per 5 ILCS 120/2(c)(1)",
      motion: "Move to enter closed session",
    });
    expect(open).toMatchObject({ isPrivate: false, description: "", motion: "" });
  });

  it("files items under their own section, ready to publish, attributed to the creator", async () => {
    resolveTemplateForType.mockResolvedValue(
      template([
        section({ title: "Consent", items: [item({ title: "Minutes" }), item({ title: "Bills" })] }),
        section({
          title: "Personnel",
          isPrivate: true,
          items: [
            item({
              title: "Employment",
              isPrivate: true,
              description: "Hires for spring",
              recommendedAction: "Approve as presented",
              recommendedActionType: "ROLL_CALL",
            }),
          ],
        }),
      ]),
    );
    const { db, log } = fakeDb();
    const result = await applyTemplateToMeeting(db, ARGS);

    const batches = log.filter((e) => e.table === agendaItems).map((e) => e.values as Row[]);
    expect(batches).toHaveLength(2);
    expect(batches[0].map((i) => [i.sectionId, i.title, i.sortOrder])).toEqual([
      ["sec-1", "Minutes", 0],
      ["sec-1", "Bills", 1],
    ]);
    expect(batches[1][0]).toMatchObject({
      sectionId: "sec-2",
      isPrivate: true,
      description: "Hires for spring",
      recommendedAction: "Approve as presented",
      recommendedActionType: "ROLL_CALL",
    });
    for (const i of batches.flat()) {
      expect(i.status).toBe("READY_TO_PUBLISH");
      expect(i.createdBy).toBe("u-1");
    }
    expect(result).toEqual({
      sectionsCreated: 2,
      itemsCreated: 3,
      templateId: "tpl-1",
      templateName: "Regular Board Meeting",
    });
  });

  it("defaults a missing action type to MOTION and blank text to empty strings", async () => {
    resolveTemplateForType.mockResolvedValue(
      template([
        section({
          items: [
            {
              ...item(),
              description: undefined as unknown as string,
              recommendedAction: undefined as unknown as string,
              recommendedActionType: undefined as unknown as TemplateItem["recommendedActionType"],
            },
          ],
        }),
      ]),
    );
    const { db, log } = fakeDb();
    await applyTemplateToMeeting(db, ARGS);
    const [row] = log.find((e) => e.table === agendaItems)!.values as Row[];
    expect(row).toMatchObject({ description: "", recommendedAction: "", recommendedActionType: "MOTION" });
  });

  it("skips the item insert and its renumber for a section with no items", async () => {
    resolveTemplateForType.mockResolvedValue(
      template([section({ title: "Call to Order" }), section({ title: "Consent", items: [item()] })]),
    );
    const { db, log } = fakeDb();
    const result = await applyTemplateToMeeting(db, ARGS);
    expect(log.filter((e) => e.table === agendaItems)).toHaveLength(1);
    expect(renumberSectionItems).toHaveBeenCalledTimes(1);
    expect(renumberSectionItems).toHaveBeenCalledWith(expect.anything(), "sec-2");
    expect(result.sectionsCreated).toBe(2);
    expect(result.itemsCreated).toBe(1);
  });
});

describe("applyTemplateToMeeting — renumbering", () => {
  it("renumbers each section's items after inserting them, then the meeting's sections last", async () => {
    resolveTemplateForType.mockResolvedValue(
      template([section({ items: [item()] }), section({ items: [item(), item()] })]),
    );
    const { db, log } = fakeDb();
    await applyTemplateToMeeting(db, ARGS);
    expect(log.map((e) => (e.op === "insert" ? (e.table === sections ? "section" : "items") : `${e.op}:${e.id}`))).toEqual([
      "section",
      "items",
      "renumberItems:sec-1",
      "section",
      "items",
      "renumberItems:sec-2",
      "renumberSections:m-1",
    ]);
  });

  it("runs the whole fill inside one transaction", async () => {
    resolveTemplateForType.mockResolvedValue(template([section({ items: [item()] })]));
    const { db, transaction } = fakeDb();
    await applyTemplateToMeeting(db, ARGS);
    expect(transaction).toHaveBeenCalledTimes(1);
    // The renumber helpers get the transaction handle, not the outer db.
    expect(renumberMeetingSections.mock.calls[0][0]).not.toBe(db);
    expect(renumberSectionItems.mock.calls[0][0]).not.toBe(db);
  });

  it("propagates a failed write instead of reporting a partial fill", async () => {
    resolveTemplateForType.mockResolvedValue(template([section({ items: [item()] })]));
    const { db } = fakeDb();
    renumberSectionItems.mockRejectedValueOnce(new Error("deadlock"));
    await expect(applyTemplateToMeeting(db, ARGS)).rejects.toThrow("deadlock");
  });
});
