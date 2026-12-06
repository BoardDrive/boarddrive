import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * These generators run from durable workflow steps, which have no request
 * headers. `isAiEnabled()` with no district finds none and answers "on", so
 * the master AI switch only holds there if the caller's tenantId reaches it.
 * Each case below switches AI off for "t-off" and checks that the function
 * asked about that district and stopped.
 */
class TestAiDisabledError extends Error {}
const isAiEnabled = vi.fn(async (_tenantId?: string | null) => false);
const getClient = vi.fn(async (tenantId?: string | null) => {
  if (!(await isAiEnabled(tenantId))) throw new TestAiDisabledError("AI off");
  throw new Error("unreachable: AI is off in every case here");
});

vi.mock("@/lib/ai-settings", () => ({
  isAiEnabled: (t?: string | null) => isAiEnabled(t),
  AiDisabledError: TestAiDisabledError,
}));
vi.mock("./gateway", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./gateway")>()),
  getClient: (t?: string | null) => getClient(t),
  getModels: async () => ({
    model: "m",
    maxTokens: 100,
  }),
}));
vi.mock("./prompts", () => ({ getPrompt: async () => "prompt" }));
vi.mock("@/lib/privacy/redact", () => ({ redactPii: async (s: string) => s }));
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: async (k: string) => (k === "aiApiKey" ? "key" : null),
  getTenantSetting: async () => null,
}));

const {
  generateItemLegalReview,
  generateItemContractReview,
  generateItemLearningReview,
  generateItemBoardQuestions,
} = await import("./item-reviews");
const { generateItemSummary, generatePodcastScript } = await import("./meeting-ai");
const { synthesizeSpeechViaGateway } = await import("./speech-ai");

beforeEach(() => {
  isAiEnabled.mockClear();
  getClient.mockClear();
});

describe("master AI switch from a workflow step", () => {
  it("legal review checks the district it was given", async () => {
    await expect(generateItemLegalReview("T", "", "", [], [], "t-off")).rejects.toThrow("AI off");
    expect(isAiEnabled).toHaveBeenCalledWith("t-off");
  });

  it("contract review checks the district it was given", async () => {
    await expect(
      generateItemContractReview("T", "", "", [], [], "t-off")
    ).rejects.toThrow("AI off");
    expect(isAiEnabled).toHaveBeenCalledWith("t-off");
  });

  it("learning review checks the district it was given", async () => {
    await expect(
      generateItemLearningReview("T", "", "", [], null, "t-off")
    ).rejects.toThrow("AI off");
    expect(isAiEnabled).toHaveBeenCalledWith("t-off");
  });

  it("board questions check the district they were given", async () => {
    await expect(
      generateItemBoardQuestions("T", "", "", [], "t-off")
    ).rejects.toThrow("AI off");
    expect(isAiEnabled).toHaveBeenCalledWith("t-off");
  });

  it("item summary checks the district it was given and produces nothing", async () => {
    const item = { title: "T", description: "", recommendedAction: "", privateNote: "", attachments: [] };
    const out = await generateItemSummary(item as never, false, undefined, "t-off");
    expect(out).toBeNull();
    expect(isAiEnabled).toHaveBeenCalledWith("t-off");
  });

  it("podcast script checks the district it was given and produces nothing", async () => {
    const out = await generatePodcastScript("M", "2026-01-01", "REGULAR", [], "t-off");
    expect(out).toBeNull();
    expect(isAiEnabled).toHaveBeenCalledWith("t-off");
  });

  it("gateway speech checks the district it was given", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      synthesizeSpeechViaGateway({ model: "x/tts", voice: "rex", text: "hi", tenantId: "t-off" })
    ).rejects.toBeInstanceOf(TestAiDisabledError);
    expect(isAiEnabled).toHaveBeenCalledWith("t-off");
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
