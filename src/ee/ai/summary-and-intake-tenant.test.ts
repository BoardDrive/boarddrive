import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Two model calls run where there is no request to read a district from: the
 * attachment summary, in a workflow step, and the email intake parse, in a
 * webhook. Each builds its client with `getClient(tenantId)`, and the property
 * that matters is that the district it is GIVEN reaches the AI master switch:
 * `isAiEnabled()` with no district reads as ON, so a call that forgot to pass
 * it would run for a district that had switched AI off, and nothing would say so.
 */

const m = vi.hoisted(() => ({
  create: vi.fn(async (_body: unknown) => ({
    choices: [
      {
        message: {
          content:
            '{"isAgendaRequest":true,"title":"Bus Routes","description":"d","sectionHint":null,"recommendedActionType":"MOTION"}',
        },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  })),
  isAiEnabled: vi.fn(async (_tenantId?: string | null) => true),
  getPrompt: vi.fn(async (_key: string, _tenantId?: string | null) => "SYSTEM"),
  redactPii: vi.fn(async (text: string, _tenantId?: string | null) => text),
  extractText: vi.fn(async (..._a: unknown[]) => "The contract text."),
}));

vi.mock("openai", () => ({
  default: class {
    chat = { completions: { create: m.create } };
  },
}));
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: async (k: string) => (k === "aiApiKey" ? "test-key" : null),
  getTenantSetting: async () => null,
}));
vi.mock("@/lib/ai-settings", () => ({
  isAiEnabled: m.isAiEnabled,
  AiDisabledError: class AiDisabledError extends Error {},
}));
vi.mock("./prompts", () => ({ getPrompt: m.getPrompt }));
vi.mock("./reporting-tags", () => ({ buildGatewayReporting: async () => ({}) }));
vi.mock("@/lib/privacy/redact", () => ({ redactPii: m.redactPii }));
vi.mock("./text-extractor", () => ({ extractTextFromFile: m.extractText }));
vi.mock("@/lib/pdf/trim", () => ({ trimPdfForAi: async (b: Buffer) => b }));

const { summarizeAttachmentForMeeting, parseAgendaIntake } = await import("./openai-compat");

beforeEach(() => {
  vi.clearAllMocks();
  m.isAiEnabled.mockResolvedValue(true);
});

describe("summarizeAttachmentForMeeting", () => {
  const call = (options: Record<string, unknown> = {}) =>
    summarizeAttachmentForMeeting(Buffer.alloc(0), "application/pdf", "Ellery_Marcus_referral.pdf", "Contract", {
      extractedText: "A contract for bus service.",
      ...options,
    });

  it("asks the district it was given whether AI is on, and redacts the name against its staff", async () => {
    await call({ tenantId: "t1" });
    expect(m.isAiEnabled).toHaveBeenCalledWith("t1");
    expect(m.getPrompt).toHaveBeenCalledWith("school_board_policy_analyst", "t1");
    // The file name and the item title go through the redactor together, in one
    // pass, and the district reaches it — the roster it keeps names from is that
    // district's.
    expect(m.redactPii).toHaveBeenCalledWith(
      expect.stringContaining("Ellery_Marcus_referral.pdf"),
      "t1"
    );
    expect(m.redactPii).toHaveBeenCalledWith(expect.stringContaining("Contract"), "t1");
  });

  it("does not call the model for a district that has AI switched off", async () => {
    m.isAiEnabled.mockImplementation(async (tenantId) => tenantId !== "t-off");
    await call({ tenantId: "t-off" }).catch(() => undefined);
    expect(m.create).not.toHaveBeenCalled();
  });
});

describe("summarizeAttachmentForMeeting reading the file itself", () => {
  it("extracts at the summary budget, not the 3,000-character labelling default", async () => {
    // The path a workflow takes for a stored file (no text handed in): a summary
    // written from the first page only would be read as a summary of the file.
    await summarizeAttachmentForMeeting(Buffer.from("x"), "application/pdf", "c.pdf", "Contract", {
      tenantId: "t1",
    });
    const options = (m.extractText.mock.calls[0] as unknown[])[3];
    expect(options).toEqual({ maxChars: 30_000, maxPages: 10 });
  });
});

describe("parseAgendaIntake", () => {
  const request = { note: "add bus routes", sectionTitles: ["Discussion"] };

  it("asks the district it was given whether AI is on", async () => {
    const draft = await parseAgendaIntake(request, "t1");
    expect(m.isAiEnabled).toHaveBeenCalledWith("t1");
    expect(m.getPrompt).toHaveBeenCalledWith("agenda_intake", "t1");
    expect(draft?.title).toBe("Bus Routes");
  });

  it("does not call the model for a district that has AI switched off", async () => {
    m.isAiEnabled.mockImplementation(async (tenantId) => tenantId !== "t-off");
    await expect(parseAgendaIntake(request, "t-off")).resolves.toBeNull();
    expect(m.create).not.toHaveBeenCalled();
  });
});
