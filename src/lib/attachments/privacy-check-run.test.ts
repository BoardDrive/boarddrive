import { beforeEach, describe, expect, it, vi } from "vitest";

// What the run writes back onto the attachment row.
const saved: Array<Record<string, unknown>> = [];
vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async () => ({
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          saved.push(values);
        },
      }),
    }),
  }),
}));

const quota = vi.fn();
vi.mock("@/lib/ai-quota", () => ({
  AI_BUCKET: "ai",
  consumeAiQuota: (...a: unknown[]) => quota(...a),
}));

const recordDisclosure = vi.fn();
vi.mock("@/lib/disclosure-log", () => ({ recordDisclosure: (...a: unknown[]) => recordDisclosure(...a) }));

const checkAttachmentPrivacy = vi.fn();
const extractRawTextForRedaction = vi.fn();
const redactPii = vi.fn();
const dispatch = { value: null as null | { provider: string; model: string } };
vi.mock("@/ee", () => ({
  checkAttachmentPrivacy: (...a: unknown[]) => checkAttachmentPrivacy(...a),
  extractRawTextForRedaction: (...a: unknown[]) => extractRawTextForRedaction(...a),
  redactPii: (...a: unknown[]) => redactPii(...a),
  withPiiTracking: async (fn: () => Promise<unknown>) => ({ result: await fn(), counts: {}, detail: {} }),
  withAiDispatchTracking: async (fn: () => Promise<unknown>) => ({ result: await fn(), dispatch: dispatch.value }),
}));

const { runPrivacyCheck } = await import("./privacy-check-run");

const job = (over: Partial<Parameters<typeof runPrivacyCheck>[0]> = {}) => ({
  tenantId: "t1",
  attachmentId: "a1",
  meetingId: "m1",
  agendaItemId: "i1",
  originalFileName: "Hearing_Report.pdf",
  mimeType: "application/pdf",
  buffer: Buffer.from(""),
  redactedText: "[PERSON_1] is recommended for expulsion.",
  piiCounts: { PERSON: 1 },
  wasPrivate: false,
  actor: { id: "u1", label: "clerk@example.org" },
  logTag: "[test]",
  ...over,
});

const decision = (confidential: number) => ({
  confidential,
  category: { student_record: 0.9, none: 0.1 },
  subject: { named: 0.9 },
});

beforeEach(() => {
  saved.length = 0;
  vi.clearAllMocks();
  quota.mockResolvedValue({ allowed: true, limit: 100 });
  redactPii.mockImplementation(async (t: string) => t);
  dispatch.value = { provider: "typesafe-ai", model: "typesafe-ai/jev" };
});

describe("runPrivacyCheck", () => {
  it("writes the model's verdict and logs the send", async () => {
    checkAttachmentPrivacy.mockResolvedValue(decision(0.97));
    await runPrivacyCheck(job());
    expect(saved).toHaveLength(1);
    expect(saved[0].privacyLevel).toBe("high");
    expect(recordDisclosure).toHaveBeenCalledWith(
      expect.objectContaining({ event: "ai_sent", attachmentId: "a1", tenantId: "t1" })
    );
  });

  it("writes low only when the model says so", async () => {
    checkAttachmentPrivacy.mockResolvedValue(decision(0.04));
    await runPrivacyCheck(job());
    expect(saved[0].privacyLevel).toBe("low");
  });

  it("sends the redacted file name, never the raw one", async () => {
    redactPii.mockImplementation(async () => "[PERSON_1]_Report.pdf");
    checkAttachmentPrivacy.mockResolvedValue(decision(0.97));
    await runPrivacyCheck(job({ originalFileName: "Kowalczyk_Report.pdf" }));
    expect(checkAttachmentPrivacy.mock.calls[0][0].fileName).toBe("[PERSON_1]_Report.pdf");
  });

  describe("never reads as clean without an answer", () => {
    it("no answer from the model → unknown", async () => {
      checkAttachmentPrivacy.mockResolvedValue(null);
      await runPrivacyCheck(job());
      expect(saved[0].privacyLevel).toBe("unknown");
    });

    it("out of daily budget → unknown, and nothing sent", async () => {
      quota.mockResolvedValue({ allowed: false, limit: 100 });
      await runPrivacyCheck(job());
      expect(saved[0].privacyLevel).toBe("unknown");
      expect(checkAttachmentPrivacy).not.toHaveBeenCalled();
    });

    it("no extractable text → unknown, and nothing sent", async () => {
      extractRawTextForRedaction.mockResolvedValue(null);
      await runPrivacyCheck(job({ redactedText: null, piiCounts: null }));
      expect(saved[0].privacyLevel).toBe("unknown");
      expect(checkAttachmentPrivacy).not.toHaveBeenCalled();
    });

    it("redaction failure → unknown, and nothing sent", async () => {
      extractRawTextForRedaction.mockResolvedValue("raw text with a name");
      redactPii.mockRejectedValue(new Error("redaction failed"));
      await runPrivacyCheck(job({ redactedText: null, piiCounts: null }));
      expect(saved[0].privacyLevel).toBe("unknown");
      expect(checkAttachmentPrivacy).not.toHaveBeenCalled();
    });
  });

  it("extracts and redacts the file itself when ingest had no redacted text", async () => {
    extractRawTextForRedaction.mockResolvedValue("raw text");
    redactPii.mockImplementation(async (t: string) => `redacted:${t}`);
    checkAttachmentPrivacy.mockResolvedValue(decision(0.04));
    await runPrivacyCheck(job({ redactedText: null, piiCounts: null }));
    expect(checkAttachmentPrivacy.mock.calls[0][0].document).toBe("redacted:raw text");
  });

  it("logs no send when nothing was dispatched", async () => {
    dispatch.value = null;
    checkAttachmentPrivacy.mockResolvedValue(null);
    await runPrivacyCheck(job());
    expect(recordDisclosure).not.toHaveBeenCalled();
  });
});
