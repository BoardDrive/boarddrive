import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `ingestAttachmentBasic` reads the tenant from the request unless it is told
 * one. The inbound-email webhook has no request, so it tells it — and the
 * property that matters is that EVERY tenant-scoped call then goes to that
 * district and none of them reaches for the request. In a multi-tenant
 * deployment a stray ambient lookup there is either a loud failure or, worse,
 * the wrong district; here it is a test failure.
 *
 * The other half is that request routes, which pass nothing, behave exactly as
 * they did.
 */

const m = vi.hoisted(() => ({
  getTenantId: vi.fn(async () => "ambient-tenant" as string | null),
  getTenantDb: vi.fn(),
  recordDisclosure: vi.fn(async () => "d1"),
  redactPii: vi.fn(async (text: string, _tenantId?: string | null) => text),
  putHostedFile: vi.fn(async (_o: unknown) => ({ key: "k", size: 3 })),
  headHostedFile: vi.fn(async (_t: string, _k: string) => ({ size: 3 })),
  inserted: [] as Record<string, unknown>[],
}));

vi.mock("@/lib/tenant", () => ({ getTenantId: m.getTenantId }));
vi.mock("@/lib/db/tenant-db", () => ({ getTenantDb: m.getTenantDb }));
vi.mock("@/lib/disclosure-log", () => ({ recordDisclosure: m.recordDisclosure }));
vi.mock("@/lib/privacy/redact", () => ({ redactPii: m.redactPii }));
vi.mock("@/lib/pdf/rotate", () => ({
  normalizePdfRotation: async (buffer: Buffer) => ({ buffer, rotationsFixed: 0 }),
}));
vi.mock("@/lib/google/drive", () => ({
  uploadFile: vi.fn(),
  getFileMetadata: vi.fn(),
  updateFileContent: vi.fn(),
}));
vi.mock("@/lib/storage/files", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage/files")>()),
  putHostedFile: m.putHostedFile,
  headHostedFile: m.headHostedFile,
}));

const { ingestAttachmentBasic } = await import("./ingest-basic");

const MEETING = { id: "m1", date: "2026-10-13", title: "Regular Board Meeting" };
const KEY = "tenants/t1/incoming/attachments/m1/s1/i1/u1/contract.pdf";

function call(extra: Record<string, unknown> = {}) {
  return ingestAttachmentBasic({
    buffer: Buffer.from("%PDF"),
    fileName: "Ellery_Marcus_referral.pdf",
    mimeType: "application/pdf",
    meeting: MEETING,
    section: { isPrivate: false },
    item: { id: "i1", isPrivate: false },
    isPrivate: true,
    actor: { id: "u1", label: "supt@lincolnhs.example" },
    placement: { kind: "hosted", provider: "neon", key: KEY } as never,
    logTag: "[test]",
    ...extra,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.inserted.length = 0;
  m.getTenantId.mockResolvedValue("ambient-tenant");
  m.getTenantDb.mockResolvedValue({
    query: { attachments: { findMany: async () => [{ sortOrder: 0 }, { sortOrder: 2 }] } },
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        m.inserted.push(v);
        return { returning: async () => [{ id: "att-1", ...v }] };
      },
    }),
  });
});

describe("ingestAttachmentBasic with an explicit tenant", () => {
  it("sends every tenant-scoped call to that district and never asks the request", async () => {
    await call({ tenantId: "t1" });

    expect(m.getTenantId).not.toHaveBeenCalled();
    expect(m.getTenantDb).toHaveBeenCalledWith("t1");
    expect(m.headHostedFile).toHaveBeenCalledWith("t1", KEY);
    // The filename is scrubbed against THIS district's staff names.
    expect(m.redactPii).toHaveBeenCalledWith(expect.any(String), "t1");
    expect(m.recordDisclosure).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "t1" }));
  });

  it("stores the file with no AI consent, board-only when asked, and after the existing rows", async () => {
    const { attachment } = await call({ tenantId: "t1" });

    expect(m.inserted[0]).toMatchObject({
      agendaItemId: "i1",
      aiConsent: false,
      isPrivate: true,
      storageKey: KEY,
      mimeType: "application/pdf",
      sortOrder: 3,
    });
    expect(attachment.id).toBe("att-1");
  });

  it("scrubs the sender's filename rather than storing it", async () => {
    m.redactPii.mockImplementation(async (t: string) => t.replace("Ellery_Marcus", "[PERSON_1]"));
    await call({ tenantId: "t1" });
    const stored = String(m.inserted[0].fileName);
    expect(stored).not.toContain("Ellery");
    expect(stored).toContain("2026-10-13 Regular Board Meeting");
  });

  it("says why nothing was sent, in the caller's words", async () => {
    await call({ tenantId: "t1", disclosureDetail: "email intake: stored without AI" });
    expect(m.recordDisclosure).toHaveBeenCalledWith(
      expect.objectContaining({ event: "consent_declined", aiConsent: false, detail: "email intake: stored without AI" })
    );
  });
});

describe("ingestAttachmentBasic and AI consent", () => {
  it("records no consent by default — every request route relies on this", async () => {
    await call();
    expect(m.inserted[0]).toMatchObject({ aiConsent: false });
    expect(m.recordDisclosure).toHaveBeenCalledWith(
      expect.objectContaining({ event: "consent_declined", aiConsent: false })
    );
  });

  it("persists a caller's decision to allow it, and logs it as a grant, not a decline", async () => {
    // It still makes no model call — this only records what the caller decided,
    // for the background jobs that will re-read it before sending anything.
    await call({ tenantId: "t1", aiConsent: true, disclosureDetail: "email intake: 'always', public" });
    expect(m.inserted[0]).toMatchObject({ aiConsent: true });
    expect(m.recordDisclosure).toHaveBeenCalledWith(
      expect.objectContaining({ event: "consent_granted", aiConsent: true, detail: "email intake: 'always', public" })
    );
  });
});

describe("ingestAttachmentBasic from a request route", () => {
  it("still reads the tenant from the request, as it always did", async () => {
    await call();

    expect(m.getTenantId).toHaveBeenCalled();
    expect(m.getTenantDb).toHaveBeenCalledWith(undefined);
    expect(m.headHostedFile).toHaveBeenCalledWith("ambient-tenant", KEY);
  });

  it("keeps its own explanation on the disclosure row", async () => {
    await call();
    expect(m.recordDisclosure).toHaveBeenCalledWith(
      expect.objectContaining({ detail: expect.stringContaining("AI file descriptions are off") })
    );
  });

  it("refuses a hosted placement when there is no tenant at all", async () => {
    m.getTenantId.mockResolvedValue(null);
    await expect(call()).rejects.toThrow();
    expect(m.inserted).toHaveLength(0);
  });
});
