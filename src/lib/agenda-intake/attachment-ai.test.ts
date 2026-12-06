import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  start: vi.fn(async (..._a: unknown[]) => ({})),
  consumeAiQuota: vi.fn(async (_t: string) => ({ allowed: true, count: 1, limit: 100 })),
  describeWorkflow: Symbol("attachmentDescriptionWorkflow"),
  summaryWorkflow: Symbol("attachmentSummaryWorkflow"),
}));

vi.mock("workflow/api", () => ({ start: m.start }));
vi.mock("@/ee", () => ({
  attachmentDescriptionWorkflow: m.describeWorkflow,
  attachmentSummaryWorkflow: m.summaryWorkflow,
}));
vi.mock("@/lib/ai-quota", () => ({ consumeAiQuota: m.consumeAiQuota }));

const { startAttachmentAi } = await import("./attachment-ai");

const args = {
  tenantId: "t1",
  item: { title: "Contract renewal" },
  meeting: { date: "2026-10-13", title: "Regular Board Meeting" },
  files: [{ attachmentId: "a1", fileName: "Contract - 2026-10-13 Regular Board Meeting.pdf", mimeType: "application/pdf" }],
  describe: true,
  summary: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.start.mockResolvedValue({});
  m.consumeAiQuota.mockResolvedValue({ allowed: true, count: 1, limit: 100 });
});

describe("startAttachmentAi", () => {
  it("starts both jobs for the file, each carrying the district", async () => {
    const started = await startAttachmentAi(args);

    expect([...started]).toEqual(["a1"]);
    expect(m.start).toHaveBeenCalledTimes(2);
    expect(m.start).toHaveBeenCalledWith(m.describeWorkflow, [
      {
        attachmentId: "a1",
        tenantId: "t1",
        meeting: { date: "2026-10-13", title: "Regular Board Meeting" },
        expectedFileName: args.files[0].fileName,
      },
    ]);
    expect(m.start).toHaveBeenCalledWith(m.summaryWorkflow, [
      {
        attachmentId: "a1",
        mimeType: "application/pdf",
        fileName: args.files[0].fileName,
        itemTitle: "Contract renewal",
        tenantId: "t1",
        extractedText: null,
      },
    ]);
  });

  it("starts only the summary when description and renaming are both off", async () => {
    const started = await startAttachmentAi({ ...args, describe: false });
    expect([...started]).toEqual(["a1"]);
    expect(m.start).toHaveBeenCalledTimes(1);
    expect(m.start).toHaveBeenCalledWith(m.summaryWorkflow, expect.anything());
    expect(m.consumeAiQuota).toHaveBeenCalledTimes(1);
  });

  it("starts only the description when the summary is not enabled, and charges once", async () => {
    const started = await startAttachmentAi({ ...args, summary: false });

    expect([...started]).toEqual(["a1"]);
    expect(m.start).toHaveBeenCalledTimes(1);
    expect(m.start.mock.calls[0][0]).toBe(m.describeWorkflow);
    expect(m.consumeAiQuota).toHaveBeenCalledTimes(1);
  });

  it("charges the district's allowance once per model call", async () => {
    await startAttachmentAi({
      ...args,
      files: [
        { attachmentId: "a1", fileName: "a.pdf", mimeType: "application/pdf" },
        { attachmentId: "a2", fileName: "b.pdf", mimeType: "application/pdf" },
      ],
    });
    expect(m.consumeAiQuota).toHaveBeenCalledTimes(4);
    expect(m.consumeAiQuota).toHaveBeenCalledWith("t1");
  });

  it("does not start a job the allowance refuses, and starts the other", async () => {
    m.consumeAiQuota
      .mockResolvedValueOnce({ allowed: false, count: 100, limit: 100 }) // the description
      .mockResolvedValueOnce({ allowed: true, count: 100, limit: 100 }); // the summary
    const started = await startAttachmentAi(args);

    expect(m.start).toHaveBeenCalledTimes(1);
    expect(m.start.mock.calls[0][0]).toBe(m.summaryWorkflow);
    expect([...started]).toEqual(["a1"]);
  });

  it("starts nothing, and reports nothing started, once the allowance is spent", async () => {
    m.consumeAiQuota.mockResolvedValue({ allowed: false, count: 100, limit: 100 });
    const started = await startAttachmentAi(args);
    expect(m.start).not.toHaveBeenCalled();
    expect(started.size).toBe(0);
  });

  it("treats an allowance it cannot check as a no — anyone can trigger this path", async () => {
    m.consumeAiQuota.mockRejectedValue(new Error("db down"));
    const started = await startAttachmentAi(args);
    expect(m.start).not.toHaveBeenCalled();
    expect(started.size).toBe(0);
  });

  it("does not throw when a job will not start, and still tries the other", async () => {
    m.start.mockRejectedValueOnce(new Error("workflow service down")).mockResolvedValueOnce({});
    const started = await startAttachmentAi(args);
    expect(m.start).toHaveBeenCalledTimes(2);
    expect([...started]).toEqual(["a1"]);
  });

  it("reports a file as not started when neither job would start", async () => {
    m.start.mockRejectedValue(new Error("workflow service down"));
    await expect(startAttachmentAi(args)).resolves.toEqual(new Set());
  });

  it("does nothing for no files", async () => {
    await startAttachmentAi({ ...args, files: [] });
    expect(m.consumeAiQuota).not.toHaveBeenCalled();
    expect(m.start).not.toHaveBeenCalled();
  });
});
