import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// An attachment can be deleted while its summary is being written: the upload
// starts the workflow, the uploader removes the file seconds later, and the
// final UPDATE finds no row. That is an expected outcome, not a fault, so it
// must not be reported at error level. A failing write still must surface.

const updateReturning = vi.fn();

vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: vi.fn(async () => ({
    query: {
      attachments: {
        findFirst: vi.fn(async () => ({ aiConsent: true })),
      },
    },
    update: () => ({
      set: () => ({
        where: () => ({ returning: updateReturning }),
      }),
    }),
  })),
}));

vi.mock("@/ee/ai", () => ({
  summarizeAttachmentForMeeting: vi.fn(async () => "A short summary."),
}));

vi.mock("@/lib/ai-usage-context", () => ({
  runWithAiUsageContext: (_ctx: unknown, fn: () => unknown) => fn(),
}));

vi.mock("@/ee/ai/dispatch", () => ({
  trackAiDispatch: (fn: () => unknown) => fn(),
}));

vi.mock("@/lib/ai-privacy", () => ({
  recordAiSend: vi.fn(async () => null),
  stampAiSend: vi.fn(async () => undefined),
}));

vi.mock("@/lib/storage/file-ref", () => ({ fileRef: vi.fn() }));
vi.mock("@/lib/storage/files", () => ({ getFileBuffer: vi.fn() }));

import { attachmentSummaryWorkflow } from "./attachment-summary";

const payload = {
  attachmentId: "00000000-0000-4000-8000-000000000001",
  mimeType: "application/pdf",
  fileName: "example.pdf",
  itemTitle: "Example item",
  tenantId: "00000000-0000-4000-8000-0000000000aa",
  extractedText: "Example text.",
};

describe("attachmentSummaryWorkflow save", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    updateReturning.mockReset();
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("warns, not errors, when the attachment was deleted before the summary was saved", async () => {
    updateReturning.mockResolvedValue([]);

    await expect(attachmentSummaryWorkflow(payload)).resolves.toBeUndefined();

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][0])).toContain(payload.attachmentId);
  });

  it("still fails loudly when the write itself fails", async () => {
    updateReturning.mockRejectedValue(new Error("connection lost"));

    await expect(attachmentSummaryWorkflow(payload)).rejects.toThrow("connection lost");
  });

  it("logs nothing when the summary is saved", async () => {
    updateReturning.mockResolvedValue([{ id: payload.attachmentId }]);

    await attachmentSummaryWorkflow(payload);

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
