import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `generateFileDescription` is called from two places: an upload request, where
 * the district is in the request headers, and a background job, where there is
 * no request. In the second, three things it reads go wrong SILENTLY without an
 * explicit district, and none of them throws:
 *
 *   - the master AI switch reads as ON (no district found → "don't block"), so a
 *     district that turned AI off would not be stopped here
 *   - the district's own `file_description` prompt is replaced by the built-in
 *     one
 *   - the file name is redacted without the district's staff-name allow-list
 *
 * So the property under test is that the district it is GIVEN reaches all
 * three, and that a request route, which gives none, behaves as before.
 */

const m = vi.hoisted(() => ({
  create: vi.fn(async (_body: unknown) => ({
    choices: [{ message: { content: '{"fileName":"Budget memo","description":"A memo about the budget."}' } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  })),
  isAiEnabled: vi.fn(async (_tenantId?: string | null) => true),
  getPrompt: vi.fn(async (_key: string, _tenantId?: string | null) => "Describe {{originalFileName}}"),
  redactPii: vi.fn(async (text: string, _tenantId?: string | null) => text),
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

const { generateFileDescription } = await import("./openai-compat");

const call = (options: Record<string, unknown> = {}) =>
  generateFileDescription(Buffer.from("x"), "application/pdf", "Ellery_Marcus_referral.pdf", {
    extractedText: "A memo about next year's budget.",
    ...options,
  });

beforeEach(() => {
  vi.clearAllMocks();
  m.isAiEnabled.mockResolvedValue(true);
});

describe("generateFileDescription with an explicit district", () => {
  it("asks that district whether AI is on, reads that district's prompt, and redacts against its staff", async () => {
    await call({ tenantId: "t1" });

    expect(m.isAiEnabled).toHaveBeenCalledWith("t1");
    expect(m.getPrompt).toHaveBeenCalledWith("file_description", "t1");
    expect(m.redactPii).toHaveBeenCalledWith("Ellery_Marcus_referral.pdf", "t1");
  });

  it("does not call the model for a district that has AI switched off", async () => {
    // The point of passing the district: with none, this would read as "on".
    m.isAiEnabled.mockImplementation(async (tenantId) => tenantId !== "t-off");
    await expect(call({ tenantId: "t-off" })).rejects.toThrow();
    expect(m.create).not.toHaveBeenCalled();
  });

  it("returns the model's name and description", async () => {
    await expect(call({ tenantId: "t1" })).resolves.toEqual({
      fileName: "Budget memo",
      description: "A memo about the budget.",
    });
  });
});

describe("generateFileDescription from a request route", () => {
  it("passes no district, exactly as before", async () => {
    await call();

    expect(m.isAiEnabled).toHaveBeenCalledWith(undefined);
    expect(m.getPrompt).toHaveBeenCalledWith("file_description", undefined);
    expect(m.redactPii).toHaveBeenCalledWith("Ellery_Marcus_referral.pdf", undefined);
    expect(m.create).toHaveBeenCalledTimes(1);
  });
});

describe("generateFileDescription with a wordy model", () => {
  it("reads the object when the model adds a sentence after it", async () => {
    // A model that appends a remark after the JSON made `JSON.parse` throw
    // "Unexpected non-whitespace character after JSON", which failed the
    // upload's description and rename (BOARDDRIVE-APP-E).
    m.create.mockResolvedValueOnce({
      choices: [
        {
          message: {
            content:
              '{\n  "fileName": "Budget memo", "description": "A memo about the budget."\n}\nLet me know if you need another name.',
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
    await expect(call({ tenantId: "t1" })).resolves.toEqual({
      fileName: "Budget memo",
      description: "A memo about the budget.",
    });
  });
});
