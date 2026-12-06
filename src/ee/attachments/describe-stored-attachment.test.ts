import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

/**
 * The background job that describes and renames an emailed file. Every test
 * here is about a property that a silent mistake would break without throwing:
 * which district each call goes to, that the safeguards are read again at run
 * time, that redaction comes first and fails closed, that a person's own
 * description or file name is never overwritten, and that the disclosure log
 * says what actually left.
 */

const m = vi.hoisted(() => ({
  rows: new Map<string, Record<string, unknown>>(),
  updates: [] as { set: Record<string, unknown>; where: { sql: string; params: unknown[] } | null }[],
  updateResults: [] as { id: string }[][],
  getTenantDb: vi.fn(),
  getFileBuffer: vi.fn(async (_ref: unknown, _tenantId: string) => Buffer.from("%PDF file")),
  recordDisclosure: vi.fn(async (_r: unknown) => "d1"),
  eligibility: vi.fn(),
  redactPii: vi.fn(async (t: string, _tenantId?: string | null) => t),
  extract: vi.fn(),
  describe: vi.fn(),
  renameFile: vi.fn(async (..._a: unknown[]) => {}),
  credentialForTenant: vi.fn(async (_t: string) => ({ kind: "tenant" })),
  usageContext: [] as unknown[],
}));

vi.mock("@/lib/db/tenant-db", () => ({ getTenantDb: m.getTenantDb }));
vi.mock("@/lib/storage/files", () => ({ getFileBuffer: m.getFileBuffer }));
vi.mock("@/lib/disclosure-log", () => ({ recordDisclosure: m.recordDisclosure }));
vi.mock("@/lib/attachments/ai-eligibility", () => ({ resolveAttachmentAiEligibility: m.eligibility }));
vi.mock("@/lib/privacy/redact", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/privacy/redact")>()),
  redactPii: m.redactPii,
}));
vi.mock("@/lib/google/drive", () => ({ renameFile: m.renameFile }));
vi.mock("@/lib/google/drive-credential", () => ({ credentialForTenant: m.credentialForTenant }));
vi.mock("@/ee/ai", () => ({
  extractRawTextForRedaction: m.extract,
  generateFileDescription: m.describe,
}));

const {
  aiFileName,
  describeFileBytes,
  describeStoredAttachment,
  gateAttachmentDescription,
  saveAttachmentDescription,
} =
  await import("./describe-stored-attachment");
const { noteAiDispatch } = await import("@/ee/ai/dispatch");
const { getAiUsageContext } = await import("@/lib/ai-usage-context");

const ROW = {
  id: "a1",
  aiConsent: true,
  description: null,
  fileName: "Budget - 2026-10-13 Regular Board Meeting.pdf",
  mimeType: "application/pdf",
  driveFileId: null,
  storageKey: "tenants/t1/incoming/attachments/m1/s1/i1/u1/budget.pdf",
  storageProvider: "neon",
  url: null,
  htmlContent: null,
  agendaItem: { id: "i1", isPrivate: false, section: { isPrivate: false, meetingId: "m1" } },
};

beforeEach(() => {
  vi.clearAllMocks();
  m.rows.clear();
  m.updates.length = 0;
  m.updateResults.length = 0;
  m.usageContext.length = 0;
  m.rows.set("a1", { ...ROW });
  m.eligibility.mockResolvedValue({ allowed: true });
  m.extract.mockResolvedValue("Budget memo. Dr. Smith will present the FY27 numbers.");
  m.redactPii.mockImplementation(async (t: string) => t.replace("Smith", "[PERSON_1]"));
  m.describe.mockImplementation(async () => {
    noteAiDispatch("test/model");
    m.usageContext.push(getAiUsageContext());
    return { fileName: "FY27 Budget Memo", description: "A memo on the FY27 budget." };
  });
  m.getTenantDb.mockResolvedValue({
    query: { attachments: { findFirst: async () => m.rows.get("a1") ?? null } },
    update: () => ({
      set: (set: Record<string, unknown>) => {
        const entry = { set, where: null as { sql: string; params: unknown[] } | null };
        m.updates.push(entry);
        return {
          where: (condition: Parameters<PgDialect["sqlToQuery"]>[0]) => {
            // The real clause, rendered — so a test can say "this write is
            // conditional in SQL", not merely "this branch was taken".
            entry.where = new PgDialect().sqlToQuery(condition);
            return { returning: async () => m.updateResults.shift() ?? [{ id: "a1" }] };
          },
        };
      },
    }),
  });
});

describe("aiFileName", () => {
  it("builds the upload pipeline's name: short name, meeting date and title, original extension", () => {
    expect(aiFileName("FY27 Budget Memo", "2026-10-13", "Regular Board Meeting", ".pdf")).toBe(
      "FY27 Budget Memo - 2026-10-13 Regular Board Meeting.pdf"
    );
  });

  it("trims the title, never the extension, when it would overflow the column", () => {
    const name = aiFileName("Memo", "2026-10-13", "x".repeat(900), ".pdf");
    expect(name.length).toBe(500);
    expect(name.endsWith(".pdf")).toBe(true);
    expect(name.startsWith("Memo - 2026-10-13 ")).toBe(true);
  });
});

describe("gateAttachmentDescription", () => {
  it("opens for a consented, undescribed, public file — reading THIS district", async () => {
    const gate = await gateAttachmentDescription("a1", "t1");
    expect(gate).toEqual({
      ok: true,
      mimeType: "application/pdf",
      fileName: ROW.fileName,
      meetingId: "m1",
      itemId: "i1",
      parts: { describe: true, rename: true },
    });
    expect(m.getTenantDb).toHaveBeenCalledWith("t1");
  });

  it("opens with only the halves the district still has on", async () => {
    m.eligibility.mockImplementation(async ({ capability }: { capability: string }) =>
      capability === "aiFileRenameEnabled" ? { allowed: true } : { allowed: false, reason: "feature_off" }
    );
    const gate = await gateAttachmentDescription("a1", "t1");
    expect(gate).toMatchObject({ ok: true, parts: { describe: false, rename: true } });
  });

  it("asks the eligibility check about the row's CURRENT section and item, not what was true when it was scheduled", async () => {
    m.rows.set("a1", { ...ROW, agendaItem: { ...ROW.agendaItem, isPrivate: true } });
    m.eligibility.mockResolvedValue({ allowed: false, reason: "private_content" });

    await expect(gateAttachmentDescription("a1", "t1")).resolves.toEqual({
      ok: false,
      reason: "private_content",
    });
    expect(m.eligibility).toHaveBeenCalledWith({
      tenantId: "t1",
      // The description job asks about the description capability, not the Pro summary.
      capability: "aiFileDescriptionEnabled",
      sectionPrivate: false,
      itemPrivate: true,
    });
  });

  it("passes on whatever reason the district's settings give (AI switched off since)", async () => {
    m.eligibility.mockResolvedValue({ allowed: false, reason: "feature_off" });
    await expect(gateAttachmentDescription("a1", "t1")).resolves.toEqual({ ok: false, reason: "feature_off" });
  });

  it.each([
    ["the row is gone", () => m.rows.delete("a1"), "missing"],
    ["consent has been withdrawn", () => m.rows.set("a1", { ...ROW, aiConsent: false }), "no_consent"],
    ["a person wrote their own description", () => m.rows.set("a1", { ...ROW, description: "Mine." }), "already_described"],
    [
      "there are no stored bytes to read",
      () => m.rows.set("a1", { ...ROW, storageKey: null, storageProvider: null }),
      "no_bytes",
    ],
  ])("closes when %s, without asking the district's settings", async (_label, arrange, reason) => {
    arrange();
    await expect(gateAttachmentDescription("a1", "t1")).resolves.toEqual({ ok: false, reason });
    expect(m.eligibility).not.toHaveBeenCalled();
  });
});

describe("describeStoredAttachment", () => {
  const gate = {
    ok: true as const,
    mimeType: "application/pdf",
    fileName: ROW.fileName,
    meetingId: "m1",
    itemId: "i1",
    parts: { describe: true, rename: true },
  };
  const run = () => describeStoredAttachment({ attachmentId: "a1", tenantId: "t1", gate });

  it("redacts the text BEFORE the model sees it, and describes only that", async () => {
    await run();
    const sent = (m.describe.mock.calls[0] as unknown[])[3] as { extractedText: string };
    expect(sent.extractedText).toContain("[PERSON_1]");
    expect(sent.extractedText).not.toContain("Smith");
  });

  it("does everything for this district: the bytes, the redaction, the model call", async () => {
    await run();
    expect(m.getFileBuffer).toHaveBeenCalledWith(expect.anything(), "t1");
    expect(m.redactPii).toHaveBeenCalledWith(expect.any(String), "t1");
    expect((m.describe.mock.calls[0] as unknown[])[3]).toMatchObject({ tenantId: "t1" });
  });

  it("attributes the spend to the district for the duration of the call", async () => {
    await run();
    expect(m.usageContext).toEqual([{ tenantId: "t1", trigger: "workflow" }]);
    // And not beyond it.
    expect(getAiUsageContext()).toBeUndefined();
  });

  it("returns the model's name and description", async () => {
    await expect(run()).resolves.toEqual({
      fileName: "FY27 Budget Memo",
      description: "A memo on the FY27 budget.",
    });
  });

  it("records what was sent, and to which model", async () => {
    await run();
    expect(m.recordDisclosure).toHaveBeenCalledTimes(1);
    expect(m.recordDisclosure).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "ai_sent",
        aiConsent: true,
        attachmentId: "a1",
        meetingId: "m1",
        agendaItemId: "i1",
        tenantId: "t1",
        dispatch: expect.objectContaining({ model: "test/model" }),
      })
    );
  });

  it("sends nothing, and logs nothing, for a file with no readable text", async () => {
    m.extract.mockResolvedValue(null);
    await expect(run()).resolves.toBeNull();
    expect(m.describe).not.toHaveBeenCalled();
    expect(m.recordDisclosure).not.toHaveBeenCalled();
  });

  it("fails CLOSED: if redaction throws, the model is never called", async () => {
    m.redactPii.mockRejectedValue(new Error("redactor down"));
    await expect(run()).resolves.toBeNull();
    expect(m.describe).not.toHaveBeenCalled();
    expect(m.recordDisclosure).not.toHaveBeenCalled();
  });

  it("does not throw when the model call fails — a retry would send the content again — and still records that it went", async () => {
    m.describe.mockImplementation(async () => {
      noteAiDispatch("test/model");
      throw new Error("gateway 500");
    });
    await expect(run()).resolves.toBeNull();
    expect(m.recordDisclosure).toHaveBeenCalledWith(
      expect.objectContaining({
        dispatch: expect.objectContaining({ model: "test/model" }),
        detail: expect.stringContaining("failed"),
      })
    );
  });

  it("does not record a send when AI was switched off before one happened", async () => {
    m.describe.mockRejectedValue(new Error("AI is disabled")); // thrown before any dispatch
    await expect(run()).resolves.toBeNull();
    expect(m.recordDisclosure).not.toHaveBeenCalled();
  });
});

/**
 * The core both the background job and the regenerate route call. The job's own
 * behavior is pinned by the `describeStoredAttachment` tests above; these are
 * the properties the route depends on that the job does not exercise: the whole
 * redacted text coming back, one redaction pass, and the log on a failed call.
 */
describe("describeFileBytes", () => {
  const base = (over: Record<string, unknown> = {}) => ({
    buffer: Buffer.from("%PDF file"),
    mimeType: "application/pdf",
    fileName: "Budget.pdf",
    tenantId: "t1",
    trigger: "request" as const,
    wantSummaryText: true,
    disclosure: {
      attachmentId: "a1",
      meetingId: "m1",
      itemId: "i1",
      actorUserId: "u1",
      actorLabel: "supt@lincolnhs.example",
      wasPrivate: false,
      detail: { described: "regenerate: ok", failed: "regenerate: failed" },
    },
    ...over,
  });

  it("returns the whole redacted text for the summary, and describes from its head", async () => {
    const long = "Dr. Smith. " + "x".repeat(6000);
    m.extract.mockResolvedValue(long);
    const result = await describeFileBytes(base());

    expect(result.status).toBe("described");
    if (result.status !== "described") return;
    expect(result.extractedText).toContain("[PERSON_1]");
    expect(result.extractedText).not.toContain("Smith");
    expect(result.extractedText).toHaveLength(long.length + "[PERSON_1]".length - "Smith".length);
    // The model got only the head of that redacted text.
    const sent = (m.describe.mock.calls[0] as unknown[])[3] as { extractedText: string; tenantId: string };
    expect(sent.extractedText).toHaveLength(3000);
    expect(sent.extractedText).toBe(result.extractedText!.slice(0, 3000));
    expect(sent.tenantId).toBe("t1");
  });

  it("redacts once, not once for the head and again for the full text", async () => {
    await describeFileBytes(base());
    expect(m.redactPii).toHaveBeenCalledTimes(1);
    expect(m.redactPii).toHaveBeenCalledWith(expect.any(String), "t1");
  });

  it("returns no summary text, and redacts only the head, when not asked for it", async () => {
    const result = await describeFileBytes(base({ wantSummaryText: false }));
    expect(result).toMatchObject({ status: "described", extractedText: null });
  });

  it("records who asked, and what the caller said the row is about", async () => {
    await describeFileBytes(base());
    expect(m.recordDisclosure).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "ai_sent",
        actorUserId: "u1",
        actorLabel: "supt@lincolnhs.example",
        meetingId: "m1",
        agendaItemId: "i1",
        detail: "regenerate: ok",
        tenantId: "t1",
      })
    );
  });

  it("establishes the caller's trigger on the usage context", async () => {
    await describeFileBytes(base({ trigger: "request" }));
    expect(m.usageContext[0]).toMatchObject({ tenantId: "t1", trigger: "request" });
  });

  it("still records what left when the model call fails, and hands back its message", async () => {
    m.describe.mockImplementation(async () => {
      noteAiDispatch("test/model");
      throw new Error("gateway timeout");
    });
    const result = await describeFileBytes(base());
    expect(result).toEqual({ status: "failed", error: "gateway timeout" });
    expect(m.recordDisclosure).toHaveBeenCalledWith(expect.objectContaining({ detail: "regenerate: failed" }));
  });

  it("sends nothing and records nothing when redaction fails", async () => {
    m.redactPii.mockRejectedValue(new Error("redaction failed"));
    const result = await describeFileBytes(base());
    expect(result).toEqual({ status: "failed", error: "redaction failed" });
    expect(m.describe).not.toHaveBeenCalled();
    expect(m.recordDisclosure).not.toHaveBeenCalled();
  });

  it("reports no_text, and sends nothing, for a file with no text layer", async () => {
    m.extract.mockResolvedValue(null);
    const result = await describeFileBytes(base());
    expect(result).toEqual({ status: "no_text" });
    expect(m.describe).not.toHaveBeenCalled();
    expect(m.recordDisclosure).not.toHaveBeenCalled();
  });
});

describe("saveAttachmentDescription", () => {
  const args = {
    attachmentId: "a1",
    tenantId: "t1",
    analysis: { fileName: "FY27 Budget Memo", description: "A memo on the FY27 budget." },
    meeting: { date: "2026-10-13", title: "Regular Board Meeting" },
    expectedFileName: ROW.fileName,
    parts: { describe: true, rename: true },
  };

  it("writes the description and the new name, keeping the extension", async () => {
    await expect(saveAttachmentDescription(args)).resolves.toEqual({ saved: true, renamed: true });
    expect(m.updates).toHaveLength(1);
    expect(m.updates[0].set).toMatchObject({
      description: "A memo on the FY27 budget.",
      fileName: "FY27 Budget Memo - 2026-10-13 Regular Board Meeting.pdf",
    });
  });

  it("makes each write conditional IN SQL: only a blank description, and only the expected name", async () => {
    m.updateResults.push([], [{ id: "a1" }]); // force both writes so both clauses can be read
    await saveAttachmentDescription(args);

    const [nameAndDescription, descriptionOnly] = m.updates.map((u) => u.where!);
    expect(nameAndDescription.sql).toMatch(/"description" is null/i);
    expect(nameAndDescription.sql).toMatch(/"file_name" = \$/);
    expect(nameAndDescription.params).toContain(ROW.fileName);
    expect(nameAndDescription.params).toContain("a1");

    expect(descriptionOnly.sql).toMatch(/"description" is null/i);
    expect(descriptionOnly.sql).not.toMatch(/"file_name"/);
  });

  it("still fills the description when a person renamed the file meanwhile, and leaves their name alone", async () => {
    m.rows.set("a1", { ...ROW, fileName: "Contract - final.pdf" });
    await expect(saveAttachmentDescription(args)).resolves.toEqual({ saved: true, renamed: false });
    expect(m.updates).toHaveLength(1);
    expect(m.updates[0].set).not.toHaveProperty("fileName");
    expect(m.updates[0].set).toHaveProperty("description");
  });

  it("falls back to description-only when the rename loses a race after the read", async () => {
    m.updateResults.push([], [{ id: "a1" }]); // the name-matching write finds nothing; the second works
    await expect(saveAttachmentDescription(args)).resolves.toEqual({ saved: true, renamed: false });
    expect(m.updates).toHaveLength(2);
    expect(m.updates[0].set).toHaveProperty("fileName");
    expect(m.updates[1].set).not.toHaveProperty("fileName");
  });

  it("writes nothing when a person described the file meanwhile", async () => {
    m.updateResults.push([], []); // both conditional writes find the description already filled
    await expect(saveAttachmentDescription(args)).resolves.toEqual({ saved: false, renamed: false });
  });

  it("writes only the name when descriptions are off, without the blank-description condition", async () => {
    await expect(
      saveAttachmentDescription({ ...args, parts: { describe: false, rename: true } })
    ).resolves.toEqual({ saved: true, renamed: true });
    expect(m.updates).toHaveLength(1);
    expect(m.updates[0].set).not.toHaveProperty("description");
    expect(m.updates[0].set).toHaveProperty("fileName");
    expect(m.updates[0].where!.sql).not.toMatch(/"description" is null/i);
  });

  it("writes only the description when renaming is off", async () => {
    await expect(
      saveAttachmentDescription({ ...args, parts: { describe: true, rename: false } })
    ).resolves.toEqual({ saved: true, renamed: false });
    expect(m.updates).toHaveLength(1);
    expect(m.updates[0].set).not.toHaveProperty("fileName");
    expect(m.updates[0].set).toHaveProperty("description");
  });

  it("does nothing for a row that is gone", async () => {
    m.rows.delete("a1");
    await expect(saveAttachmentDescription(args)).resolves.toEqual({ saved: false, renamed: false });
    expect(m.updates).toHaveLength(0);
  });

  it("renames the file in the district's Drive too, only when the rename was applied", async () => {
    m.rows.set("a1", { ...ROW, driveFileId: "drive-1", storageKey: null, storageProvider: null });
    await saveAttachmentDescription(args);
    expect(m.credentialForTenant).toHaveBeenCalledWith("t1");
    expect(m.renameFile).toHaveBeenCalledWith(
      expect.anything(),
      "drive-1",
      "FY27 Budget Memo - 2026-10-13 Regular Board Meeting.pdf"
    );

    m.renameFile.mockClear();
    m.rows.set("a1", { ...ROW, driveFileId: "drive-1", fileName: "Renamed by a person.pdf" });
    await saveAttachmentDescription(args);
    expect(m.renameFile).not.toHaveBeenCalled();
  });

  it("does not fail the save when the Drive rename fails", async () => {
    m.rows.set("a1", { ...ROW, driveFileId: "drive-1" });
    m.renameFile.mockRejectedValueOnce(new Error("drive down"));
    await expect(saveAttachmentDescription(args)).resolves.toEqual({ saved: true, renamed: true });
  });
});
