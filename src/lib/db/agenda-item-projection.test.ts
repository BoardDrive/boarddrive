import { describe, expect, it } from "vitest";

/**
 * `mapAgendaItem` is the allowlist projection every route that returns agenda
 * items must go through.
 *
 * It exists because three routes — the sections list, the section's items list
 * and the single-item GET — used to hand-roll the opposite: a BLOCKLIST that
 * deleted `aiSummary` and `description` and called it filtered. A blocklist
 * only removes the fields whoever wrote it thought of, so those routes kept
 * shipping `htmlContent` (the entire body of a board-only HTML paste) and every
 * PRIVATE attachment row hanging off a PUBLIC item, to any authenticated
 * caller — including a READER, who is meant to see exactly what the public sees.
 *
 * The cases below are the leak, pinned. The last one is the important one: it
 * asserts the projection is an allowlist by construction, so a column added to
 * `attachments` later is invisible to clients until someone names it here.
 *
 * The databases are mocked; what is under test is the projection, not Postgres.
 */

import { vi } from "vitest";

vi.mock("../tenant", () => ({
  getTenantContext: async () => ({ id: "t1", plan: "DEFAULT", slug: "d" }),
  getTenantId: async () => "t1",
}));

vi.mock("../settings", () => ({
  getTenantSetting: async () => null,
  getTenantSettings: async () => ({}),
}));

vi.mock("./tenant-db", () => ({
  getTenantDb: async () => {
    throw new Error("getTenantDb() must not be reached by the item projection");
  },
}));

const { mapAgendaItem, hideAiForViewer } = await import("./queries");
const { fileRef } = await import("../storage/file-ref");

const reader = { id: "u-reader", role: "READER" as const };
const president = { id: "u-pres", role: "BOARD_PRESIDENT" as const };

/** A public item carrying one public and one private attachment. */
function publicItem() {
  return {
    id: "i1",
    sectionId: "s1",
    title: "Transportation contract",
    description: "<p>Public description</p>",
    recommendedAction: "Approve",
    recommendedActionType: "APPROVE",
    sortOrder: 0,
    status: "READY",
    isPrivate: false,
    createdBy: "u-staff",
    aiSummary: "Board-only private note",
    aiSummaryAt: new Date("2026-01-01"),
    attachments: [
      {
        id: "a-public",
        agendaItemId: "i1",
        fileName: "agenda-packet.pdf",
        description: "A description",
        driveFileId: "drive-public",
        storageKey: null,
        storageProvider: null,
        mimeType: "application/pdf",
        fileSize: 100,
        sortOrder: 0,
        isPrivate: false,
        url: null,
        htmlContent: null,
        aiSummary: "summary of the public file",
        aiSummaryAt: new Date("2026-01-01"),
      },
      {
        id: "a-private",
        agendaItemId: "i1",
        fileName: "student-referral.pdf",
        description: "Private description",
        driveFileId: "drive-private",
        storageKey: "tenants/t1/private.pdf",
        storageProvider: "vercel-blob",
        mimeType: "text/html-snippet",
        fileSize: 200,
        sortOrder: 1,
        isPrivate: true,
        url: null,
        htmlContent: "<p>Board-only pasted body</p>",
        aiSummary: "summary of the private file",
        aiSummaryAt: new Date("2026-01-01"),
      },
    ],
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ctxFor = (user: any, hideAi: boolean) => ({
  sectionIsPrivate: false,
  meetingStatus: "PUBLISHED" as const,
  user,
  hideAi,
});

describe("mapAgendaItem", () => {
  it("drops a private attachment hanging off a public item for a READER", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mapped = mapAgendaItem(publicItem() as any, ctxFor(reader, true));

    expect(mapped.attachments.map((a) => a.id)).toEqual(["a-public"]);
  });

  it("keeps that attachment for a board role who may see private content", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mapped = mapAgendaItem(publicItem() as any, ctxFor(president, false));

    expect(mapped.attachments.map((a) => a.id)).toEqual(["a-public", "a-private"]);
  });

  it("never emits htmlContent, to any role", () => {
    for (const [user, hideAi] of [
      [reader, true],
      [president, false],
    ] as const) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mapped = mapAgendaItem(publicItem() as any, ctxFor(user, hideAi));
      for (const attachment of mapped.attachments) {
        expect(attachment).not.toHaveProperty("htmlContent");
      }
    }
  });

  it("withholds the board-only AI note and the author id from a READER", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mapped = mapAgendaItem(publicItem() as any, ctxFor(reader, true));

    expect(mapped.aiSummary).toBeNull();
    expect(mapped.createdBy).toBeNull();
    expect(mapped.attachments[0].aiSummary).toBeNull();
    expect(mapped.attachments[0].description).toBeUndefined();
  });

  it("is an allowlist — an unnamed column cannot ride along", () => {
    const item = publicItem() as Record<string, unknown>;
    // Stand in for a column someone adds to `attachments` later.
    (item.attachments as Record<string, unknown>[])[0].internalAuditNote = "leak me";

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mapped = mapAgendaItem(item as any, ctxFor(president, false));

    expect(mapped.attachments[0]).not.toHaveProperty("internalAuditNote");
  });

  it("never emits the real hosted storage key, but still reads as hosted", () => {
    // The key ends in the ORIGINAL upload name, which PII redaction does not
    // touch — only the row's fileName is renamed.
    const item = publicItem() as Record<string, unknown>;
    const attachments = item.attachments as Record<string, unknown>[];
    attachments[0] = {
      ...attachments[0],
      driveFileId: null,
      storageKey: "tenants/t1/incoming/attachments/m/s/i/up/Ellery_Marcus_referral.pdf",
      storageProvider: "vercel_blob",
    };

    for (const [user, hideAi] of [
      [null, true],
      [president, false],
    ] as const) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const [mapped] = mapAgendaItem(item as any, ctxFor(user, hideAi)).attachments;
      expect(JSON.stringify(mapped)).not.toContain("Ellery");
      expect(JSON.stringify(mapped)).not.toContain("tenants/");
      expect(fileRef(mapped)?.kind).toBe("hosted");
    }
  });

  it("hideAiForViewer treats STAFF on a published meeting as reader-equivalent", () => {
    const staff = { id: "u-staff", role: "STAFF" as const };
    expect(hideAiForViewer(staff, "PUBLISHED")).toBe(true);
    expect(hideAiForViewer(staff, "DRAFT")).toBe(false);
    expect(hideAiForViewer(null, "PUBLISHED")).toBe(true);
  });
});
