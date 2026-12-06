import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Two halves. The rules for which emailed files are taken are pure and tested
 * directly. The orchestration — which storage, in what order, what a failure
 * costs — is tested with storage and ingest mocked, because what matters there
 * is which calls are made and with what, not what S3 does with them.
 */

const m = vi.hoisted(() => ({
  featureEnabled: vi.fn(async () => true),
  canAddAttachment: vi.fn(() => true),
  getFileWritesTo: vi.fn(async () => "hosted" as "hosted" | "drive"),
  tenantHostedStorageAvailable: vi.fn(async () => true),
  driveCredentialAvailable: vi.fn(async () => false),
  getTenantSetting: vi.fn(async () => null as string | null),
  credentialForTenant: vi.fn(async () => ({ kind: "tenant", tenantId: "t1" })),
  resolveMeetingDraftFolder: vi.fn(async () => "folder-1"),
  putHostedFile: vi.fn(async (_options: unknown) => ({ key: "k", size: 1 })),
  deleteStoredFile: vi.fn(async (_ref: unknown, _tenantId: string) => {}),
  ingestAttachmentBasic: vi.fn(),
  eligibility: vi.fn(),
  startAttachmentAi: vi.fn(),
  order: [] as string[],
}));

vi.mock("@/lib/permissions", () => ({ canAddAttachment: m.canAddAttachment }));
vi.mock("@/lib/features-server", () => ({ featureEnabled: m.featureEnabled }));
vi.mock("@/lib/settings", () => ({ getTenantSetting: m.getTenantSetting }));
vi.mock("@/lib/attachments/ingest-basic", () => ({ ingestAttachmentBasic: m.ingestAttachmentBasic }));
vi.mock("@/lib/attachments/ai-eligibility", () => ({ resolveAttachmentAiEligibility: m.eligibility }));
vi.mock("./attachment-ai", () => ({ startAttachmentAi: m.startAttachmentAi }));
vi.mock("@/lib/google/drive", () => ({ resolveMeetingDraftFolder: m.resolveMeetingDraftFolder }));
vi.mock("@/lib/google/drive-credential", () => ({
  credentialForTenant: m.credentialForTenant,
  driveCredentialAvailable: m.driveCredentialAvailable,
}));
vi.mock("@/lib/storage/files", () => ({
  putHostedFile: m.putHostedFile,
  deleteStoredFile: m.deleteStoredFile,
}));
vi.mock("@/lib/storage/tenant-store", () => ({
  tenantHostedStorageAvailable: m.tenantHostedStorageAvailable,
}));
vi.mock("@/lib/storage/writes-to", () => ({ getFileWritesTo: m.getFileWritesTo }));

const {
  ACCEPTED_TYPES,
  MAX_EMAIL_ATTACHMENTS,
  MAX_EMAIL_ATTACHMENT_BYTES,
  classifyAttachment,
  describeSkip,
  planAttachments,
  storeEmailAttachments,
  summarizeAttachments,
} = await import("./attachments");
type InboundAttachment = import("./attachments").InboundAttachment;
type AttachmentSkipReason = import("./attachments").AttachmentSkipReason;

const PDF_BYTES = Buffer.from("%PDF-1.4\n%…\n");
const pdf = (name = "contract.pdf", content: Buffer | null = PDF_BYTES): InboundAttachment => ({
  filename: name,
  size: content?.length ?? 5_000_000,
  content,
});

describe("classifyAttachment", () => {
  it("takes a PDF by its bytes and names its type itself", () => {
    expect(classifyAttachment(pdf())).toEqual({ ok: true, mimeType: "application/pdf" });
  });

  it("reads the extension case-insensitively and ignores a path in the name", () => {
    expect(classifyAttachment(pdf("C:\\Users\\dan\\Contract.PDF")).ok).toBe(true);
  });

  it("refuses a type the upload dialog does not offer, whatever the bytes are", () => {
    for (const name of ["setup.exe", "page.html", "logo.svg", "archive.zip", "noextension", ".pdf"]) {
      expect(classifyAttachment(pdf(name))).toEqual({ ok: false, reason: "unsupported_type" });
    }
  });

  it("refuses a file that is not what its extension says", () => {
    const html = Buffer.from("<html><script>alert(1)</script></html>");
    expect(classifyAttachment(pdf("contract.pdf", html))).toEqual({ ok: false, reason: "invalid_file" });
    expect(classifyAttachment(pdf("empty.pdf", Buffer.alloc(0)))).toEqual({ ok: false, reason: "invalid_file" });
  });

  it("accepts each offered type by its own signature, and no other's", () => {
    const samples: Record<string, Buffer> = {
      pdf: PDF_BYTES,
      doc: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]),
      docx: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]),
      xls: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]),
      xlsx: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]),
      ppt: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]),
      pptx: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]),
      png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
      jpg: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      gif: Buffer.from("GIF89a\0"),
    };
    expect(Object.keys(samples).sort()).toEqual(Object.keys(ACCEPTED_TYPES).sort());
    for (const [ext, bytes] of Object.entries(samples)) {
      expect(classifyAttachment(pdf(`f.${ext}`, bytes)).ok, ext).toBe(true);
      // A PDF's bytes are not a Word document.
      if (ext !== "pdf") expect(classifyAttachment(pdf(`f.${ext}`, PDF_BYTES)).ok, ext).toBe(false);
    }
  });

  it("reports a file whose bytes were not sent as too large, not as broken", () => {
    expect(classifyAttachment(pdf("big.pdf", null))).toEqual({ ok: false, reason: "too_large" });
  });

  it("but an unsupported type stays unsupported even when its bytes were not sent", () => {
    expect(classifyAttachment(pdf("big.zip", null))).toEqual({ ok: false, reason: "unsupported_type" });
  });
});

describe("planAttachments", () => {
  it("keeps the first files and drops the ones past the count limit", () => {
    const files = Array.from({ length: MAX_EMAIL_ATTACHMENTS + 2 }, (_, i) => pdf(`f${i}.pdf`));
    const reasons = planAttachments(files).verdicts.map((v) => (v.ok ? "ok" : v.reason));
    expect(reasons).toEqual([...Array(MAX_EMAIL_ATTACHMENTS).fill("ok"), "too_many", "too_many"]);
  });

  it("does not spend the count limit on files it refused", () => {
    const files = [
      ...Array.from({ length: 4 }, (_, i) => pdf(`bad${i}.exe`)),
      ...Array.from({ length: MAX_EMAIL_ATTACHMENTS }, (_, i) => pdf(`f${i}.pdf`)),
    ];
    const verdicts = planAttachments(files).verdicts;
    expect(verdicts.slice(4).every((v) => v.ok)).toBe(true);
  });

  it("stops at the total size, keeping what came first", () => {
    const half = Buffer.concat([PDF_BYTES, Buffer.alloc(MAX_EMAIL_ATTACHMENT_BYTES / 2 - PDF_BYTES.length + 1)]);
    const verdicts = planAttachments([pdf("a.pdf", half), pdf("b.pdf", half), pdf("c.pdf", PDF_BYTES)]).verdicts;
    expect(verdicts[0].ok).toBe(true);
    // b would take the total over; c is small and still fits behind it.
    expect(verdicts[1]).toEqual({ ok: false, reason: "too_large" });
    expect(verdicts[2].ok).toBe(true);
  });
});

describe("describeSkip", () => {
  it("has words for every reason", () => {
    const reasons: AttachmentSkipReason[] = [
      "too_large", "unsupported_type", "invalid_file", "too_many", "not_permitted",
      "uploads_disabled", "no_storage", "failed", "pending",
    ];
    for (const reason of reasons) expect(describeSkip(reason).length).toBeGreaterThan(10);
  });
});

describe("summarizeAttachments", () => {
  it("says nothing when there were no files", () => {
    expect(summarizeAttachments([])).toBeUndefined();
  });

  it("counts what was added and why the rest was not — and never names a file", () => {
    const line = summarizeAttachments([
      { name: "Ellery_Marcus_referral.pdf", status: "added", attachmentId: "a1" },
      { name: "b.exe", status: "skipped", reason: "unsupported_type" },
      { name: "c.exe", status: "skipped", reason: "unsupported_type" },
      { name: "d.pdf", status: "skipped", reason: "too_large" },
    ]);
    expect(line).toBe("attachments: 1 added; skipped: 2 unsupported_type, 1 too_large");
    expect(line).not.toContain("Ellery");
  });

  it("omits the skipped clause when everything was added", () => {
    expect(summarizeAttachments([{ name: "a.pdf", status: "added", attachmentId: "a1" }])).toBe(
      "attachments: 1 added"
    );
  });
});

describe("accepted types", () => {
  it("are exactly the ones the upload dialog offers", () => {
    const source = readFileSync(path.resolve(import.meta.dirname, "../../components/file-upload.tsx"), "utf8");
    const accept = /accept="([^"]+)"/.exec(source)?.[1];
    expect(accept, "file-upload.tsx no longer has an accept attribute this test can read").toBeTruthy();
    const offered = accept!.split(",").map((e) => e.trim().replace(/^\./, "")).sort();
    expect(Object.keys(ACCEPTED_TYPES).sort()).toEqual(offered);
  });
});

describe("storeEmailAttachments", () => {
  const ctx = {
    tenantId: "t1",
    plan: "PRO" as const,
    meeting: { id: "m1", date: "2026-10-13", title: "Regular Board Meeting", driveFolderId: null },
    section: { id: "s1", isPrivate: false },
    item: { id: "i1", title: "Contract", isPrivate: false },
    sender: { id: "u1", role: "ADMIN" as const, label: "supt@lincolnhs.example" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    m.featureEnabled.mockResolvedValue(true);
    m.canAddAttachment.mockReturnValue(true);
    m.getFileWritesTo.mockResolvedValue("hosted");
    m.tenantHostedStorageAvailable.mockResolvedValue(true);
    m.driveCredentialAvailable.mockResolvedValue(false);
    m.getTenantSetting.mockResolvedValue(null);
    let n = 0;
    m.order.length = 0;
    m.ingestAttachmentBasic.mockImplementation(async () => {
      m.order.push("ingest");
      n += 1;
      return {
        status: "created",
        attachment: { id: `att-${n}`, fileName: `Stored ${n} - 2026-10-13 Regular Board Meeting.pdf`, mimeType: "application/pdf" },
      };
    });
    // The default is a district whose consent mode does not cover an emailed file.
    m.eligibility.mockResolvedValue({ allowed: false, reason: "consent_mode" });
    m.startAttachmentAi.mockImplementation(async (a: { files: { attachmentId: string }[] }) => {
      m.order.push("ai");
      return new Set(a.files.map((f) => f.attachmentId));
    });
  });

  it("does nothing, and touches no storage, for an email with no files", async () => {
    expect(await storeEmailAttachments(ctx, [])).toEqual([]);
    expect(m.getFileWritesTo).not.toHaveBeenCalled();
  });

  it("does not touch storage when nothing survives the rules", async () => {
    const outcomes = await storeEmailAttachments(ctx, [pdf("setup.exe")]);
    expect(outcomes).toEqual([{ name: "setup.exe", status: "skipped", reason: "unsupported_type" }]);
    expect(m.getFileWritesTo).not.toHaveBeenCalled();
    expect(m.putHostedFile).not.toHaveBeenCalled();
  });

  it("hosted: writes under this district's own key, then ingests board-only, with no AI and this tenant", async () => {
    const outcomes = await storeEmailAttachments(ctx, [pdf("Q3 Budget.pdf"), pdf("memo.pdf")]);

    expect(outcomes).toEqual([
      { name: "Q3 Budget.pdf", status: "added", attachmentId: "att-1" },
      { name: "memo.pdf", status: "added", attachmentId: "att-2" },
    ]);
    const put = m.putHostedFile.mock.calls[0][0] as unknown as { tenantId: string; key: string; contentType: string };
    expect(put.tenantId).toBe("t1");
    expect(put.key).toMatch(/^tenants\/t1\/incoming\/attachments\/m1\/s1\/i1\/[0-9a-f-]{36}\/Q3_Budget\.pdf$/);
    expect(put.contentType).toBe("application/pdf");

    const ingest = m.ingestAttachmentBasic.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(ingest).toMatchObject({
      isPrivate: true,
      tenantId: "t1",
      mimeType: "application/pdf",
      placement: { kind: "hosted", key: put.key },
      actor: { id: "u1", label: "supt@lincolnhs.example" },
    });
    expect(ingest.cred).toBeUndefined();
    expect(String(ingest.disclosureDetail)).toContain("without AI");
  });

  it("gives every file its own key, so one cannot replace another", async () => {
    await storeEmailAttachments(ctx, [pdf("a.pdf"), pdf("a.pdf")]);
    const keys = m.putHostedFile.mock.calls.map((c) => (c[0] as unknown as { key: string }).key);
    expect(new Set(keys).size).toBe(2);
  });

  it("drive: resolves the meeting folder for THIS tenant and uploads with the district's credential", async () => {
    m.getFileWritesTo.mockResolvedValue("drive");
    m.driveCredentialAvailable.mockResolvedValue(true);
    m.getTenantSetting.mockResolvedValue("root-folder");

    const outcomes = await storeEmailAttachments(ctx, [pdf()]);

    expect(outcomes[0]).toMatchObject({ status: "added" });
    expect(m.resolveMeetingDraftFolder).toHaveBeenCalledWith(expect.anything(), ctx.meeting, "t1");
    expect(m.putHostedFile).not.toHaveBeenCalled();
    expect(m.ingestAttachmentBasic.mock.calls[0][0]).toMatchObject({
      placement: { kind: "upload", parentFolderId: "folder-1" },
      cred: { kind: "tenant", tenantId: "t1" },
      tenantId: "t1",
    });
  });

  it("skips with no_storage when the district has nowhere to put a file", async () => {
    m.tenantHostedStorageAvailable.mockResolvedValue(false);
    const outcomes = await storeEmailAttachments(ctx, [pdf()]);
    expect(outcomes).toEqual([{ name: "contract.pdf", status: "skipped", reason: "no_storage" }]);
    expect(m.ingestAttachmentBasic).not.toHaveBeenCalled();
  });

  it("skips when the district has switched file uploads off", async () => {
    m.featureEnabled.mockResolvedValue(false);
    const outcomes = await storeEmailAttachments(ctx, [pdf()]);
    expect(outcomes[0]).toMatchObject({ status: "skipped", reason: "uploads_disabled" });
    expect(m.putHostedFile).not.toHaveBeenCalled();
  });

  it("skips when the sender may not attach to the item", async () => {
    m.canAddAttachment.mockReturnValue(false);
    const outcomes = await storeEmailAttachments(ctx, [pdf()]);
    expect(outcomes[0]).toMatchObject({ status: "skipped", reason: "not_permitted" });
  });

  it("one file failing does not lose the others, and its stored object is removed", async () => {
    m.ingestAttachmentBasic
      .mockReset()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce({ status: "created", attachment: { id: "att-ok" } });

    const outcomes = await storeEmailAttachments(ctx, [pdf("a.pdf"), pdf("b.pdf")]);

    expect(outcomes).toEqual([
      { name: "a.pdf", status: "skipped", reason: "failed" },
      { name: "b.pdf", status: "added", attachmentId: "att-ok" },
    ]);
    const firstKey = (m.putHostedFile.mock.calls[0][0] as unknown as { key: string }).key;
    expect(m.deleteStoredFile).toHaveBeenCalledTimes(1);
    expect(m.deleteStoredFile.mock.calls[0][0]).toMatchObject({ kind: "hosted", key: firstKey });
  });

  it("returns one outcome per file, in the order they arrived", async () => {
    const outcomes = await storeEmailAttachments(ctx, [pdf("a.pdf"), pdf("x.exe"), pdf("b.pdf")]);
    expect(outcomes.map((o) => [o.name, o.status])).toEqual([
      ["a.pdf", "added"],
      ["x.exe", "skipped"],
      ["b.pdf", "added"],
    ]);
  });

  describe("AI, for a district whose consent mode allows it", () => {
    beforeEach(() => m.eligibility.mockResolvedValue({ allowed: true }));

    it("decides once, from the district's settings and the item's privacy — never from the email", async () => {
      await storeEmailAttachments(ctx, [pdf("a.pdf"), pdf("b.pdf")]);
      // Once per job — description/rename and summary — never once per file.
      expect(m.eligibility).toHaveBeenCalledTimes(2);
      for (const capability of [["aiFileDescriptionEnabled", "aiFileRenameEnabled"], "aiAttachmentSummaryEnabled"]) {
        expect(m.eligibility).toHaveBeenCalledWith({
          tenantId: "t1",
          plan: "PRO",
          capability,
          sectionPrivate: false,
          itemPrivate: false,
        });
      }
    });

    it("starts the description job without the summary when only the description is enabled", async () => {
      m.eligibility.mockImplementation(async (c?: { capability?: unknown }) =>
        Array.isArray(c?.capability)
          ? { allowed: true }
          : { allowed: false, reason: "feature_off" }
      );
      await storeEmailAttachments(ctx, [pdf("a.pdf")]);
      expect(m.startAttachmentAi).toHaveBeenCalledWith(expect.objectContaining({ describe: true, summary: false }));
    });

    it("starts the summary alone, and records consent, when description and renaming are both off", async () => {
      m.eligibility.mockImplementation(async (c?: { capability?: unknown }) =>
        c?.capability === "aiAttachmentSummaryEnabled"
          ? { allowed: true }
          : { allowed: false, reason: "feature_off" }
      );
      await storeEmailAttachments(ctx, [pdf("a.pdf")]);
      const ingest = m.ingestAttachmentBasic.mock.calls[0][0] as unknown as Record<string, unknown>;
      expect(ingest.aiConsent).toBe(true);
      expect(m.startAttachmentAi).toHaveBeenCalledWith(expect.objectContaining({ describe: false, summary: true }));
    });

    it("hands the decision the section's and the item's privacy, whichever way each is set", async () => {
      // A closed session is the case this exists for: with everything public, a
      // decision that ignored privacy would look exactly the same.
      const private_ = { ...ctx, section: { id: "s1", isPrivate: true }, item: { ...ctx.item, isPrivate: true } };
      await storeEmailAttachments(private_, [pdf()]);
      expect(m.eligibility).toHaveBeenLastCalledWith(expect.objectContaining({ sectionPrivate: true, itemPrivate: true }));

      await storeEmailAttachments({ ...ctx, item: { ...ctx.item, isPrivate: true } }, [pdf()]);
      expect(m.eligibility).toHaveBeenLastCalledWith(expect.objectContaining({ sectionPrivate: false, itemPrivate: true }));

      await storeEmailAttachments({ ...ctx, section: { id: "s1", isPrivate: true } }, [pdf()]);
      expect(m.eligibility).toHaveBeenLastCalledWith(expect.objectContaining({ sectionPrivate: true, itemPrivate: false }));
    });

    it("records the consent on each file, and says why", async () => {
      await storeEmailAttachments(ctx, [pdf()]);
      const ingest = m.ingestAttachmentBasic.mock.calls[0][0] as unknown as Record<string, unknown>;
      expect(ingest.aiConsent).toBe(true);
      expect(String(ingest.disclosureDetail)).toContain("'always'");
    });

    it("starts the jobs for the files that were stored, with what they were stored as", async () => {
      const outcomes = await storeEmailAttachments(ctx, [pdf("a.pdf"), pdf("b.pdf")]);

      expect(m.startAttachmentAi).toHaveBeenCalledTimes(1);
      expect(m.startAttachmentAi).toHaveBeenCalledWith({
        tenantId: "t1",
        item: { title: "Contract" },
        meeting: { date: "2026-10-13", title: "Regular Board Meeting" },
        files: [
          { attachmentId: "att-1", fileName: "Stored 1 - 2026-10-13 Regular Board Meeting.pdf", mimeType: "application/pdf" },
          { attachmentId: "att-2", fileName: "Stored 2 - 2026-10-13 Regular Board Meeting.pdf", mimeType: "application/pdf" },
        ],
        describe: true,
        summary: true,
      });
      expect(outcomes.map((o) => o.status === "added" && o.ai)).toEqual([true, true]);
    });

    it("starts them only after EVERY file is stored, so a slow job cannot hold up or lose a file", async () => {
      await storeEmailAttachments(ctx, [pdf("a.pdf"), pdf("b.pdf")]);
      expect(m.order).toEqual(["ingest", "ingest", "ai"]);
    });

    it("starts jobs only for files that actually made it onto the item", async () => {
      m.ingestAttachmentBasic.mockReset();
      m.ingestAttachmentBasic
        .mockRejectedValueOnce(new Error("db down"))
        .mockResolvedValueOnce({
          status: "created",
          attachment: { id: "att-ok", fileName: "Ok.pdf", mimeType: "application/pdf" },
        });

      const outcomes = await storeEmailAttachments(ctx, [pdf("a.pdf"), pdf("b.pdf")]);

      const files = (m.startAttachmentAi.mock.calls[0][0] as { files: { attachmentId: string }[] }).files;
      expect(files.map((f) => f.attachmentId)).toEqual(["att-ok"]);
      expect(outcomes[0]).toMatchObject({ status: "skipped", reason: "failed" });
      expect(outcomes[1]).toMatchObject({ status: "added", ai: true });
    });

    it("does not claim AI is coming for a file whose jobs did not start (the allowance was spent)", async () => {
      m.startAttachmentAi.mockResolvedValue(new Set());
      const outcomes = await storeEmailAttachments(ctx, [pdf()]);
      expect(outcomes[0]).toEqual({ name: "contract.pdf", status: "added", attachmentId: "att-1" });
    });

    it("still reports the files as stored if starting the jobs throws", async () => {
      m.startAttachmentAi.mockRejectedValue(new Error("boom"));
      const outcomes = await storeEmailAttachments(ctx, [pdf()]);
      expect(outcomes[0]).toMatchObject({ status: "added", attachmentId: "att-1" });
    });

    it("starts no jobs when no file was stored", async () => {
      await storeEmailAttachments(ctx, [pdf("setup.exe")]);
      expect(m.eligibility).not.toHaveBeenCalled();
      expect(m.startAttachmentAi).not.toHaveBeenCalled();
    });
  });

  describe("AI, for a district whose consent mode does not cover an emailed file", () => {
    it("stores the file with no consent, says so, and starts nothing", async () => {
      const outcomes = await storeEmailAttachments(ctx, [pdf()]);

      const ingest = m.ingestAttachmentBasic.mock.calls[0][0] as unknown as Record<string, unknown>;
      expect(ingest.aiConsent).toBe(false);
      expect(String(ingest.disclosureDetail)).toContain("without AI");
      expect(m.startAttachmentAi).not.toHaveBeenCalled();
      expect(outcomes[0]).toEqual({ name: "contract.pdf", status: "added", attachmentId: "att-1" });
    });

    it("does not consult the eligibility check for files it will not store (skipped for storage)", async () => {
      m.tenantHostedStorageAvailable.mockResolvedValue(false);
      await storeEmailAttachments(ctx, [pdf()]);
      expect(m.eligibility).not.toHaveBeenCalled();
    });
  });

  it("does not throw when settings cannot be read", async () => {
    m.featureEnabled.mockRejectedValue(new Error("settings down"));
    const outcomes = await storeEmailAttachments(ctx, [pdf()]);
    expect(outcomes[0]).toMatchObject({ status: "skipped", reason: "failed" });
  });
});
