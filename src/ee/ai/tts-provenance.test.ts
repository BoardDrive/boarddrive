import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The podcast is the one AI output with no surface to label — a listener has
 * no header, no document, no screen. So the guarantee has to be that the line
 * is synthesized on every rendering, no matter what the script says: the
 * script is user-editable and the prompt is district-editable, which is
 * precisely why the notice lives at synthesis instead of in either of them.
 */
const synthesizeSpeech = vi.fn(async (_request: unknown) => [{ audioContent: new Uint8Array([1, 2, 3]) }]);

vi.mock("@google-cloud/text-to-speech", () => ({
  TextToSpeechClient: class {
    synthesizeSpeech = synthesizeSpeech;
  },
  protos: { google: { cloud: { texttospeech: { v1: {} } } } },
}));
let ttsModel: string | null = null;
const gatewaySpeech = vi.fn(async (_args: { model: string; voice: string; text: string; tenantId: string }) => Buffer.from([9]));

vi.mock("@/lib/settings", () => ({
  getPlatformSetting: async (key: string) => (key === "aiModelTts" ? ttsModel : "{}"),
}));
vi.mock("./openai-compat", () => ({
  synthesizeSpeechViaGateway: (args: { model: string; voice: string; text: string; tenantId: string }) => gatewaySpeech(args),
}));
vi.mock("@/lib/google/federation", () => ({
  federatedAuthClient: () => ({}),
  platformFederationConfigured: () => true,
  platformServiceAccountEmail: () => "svc@example.iam.gserviceaccount.com",
}));
vi.mock("@/lib/google/credentials", () => ({ CLOUD_PLATFORM_SCOPES: [] }));

const { generatePodcastAudio } = await import("./tts");

beforeEach(() => {
  synthesizeSpeech.mockClear();
  gatewaySpeech.mockClear();
  ttsModel = null;
});

/** Text handed to the TTS API, in order. */
function spokenText(): string[] {
  return synthesizeSpeech.mock.calls.map((c) => (c[0] as { input: { text: string } }).input.text);
}

describe("podcast audio provenance", () => {
  it("speaks the notice before the first scripted line", async () => {
    await generatePodcastAudio([
      { speaker: "Alex", text: "Welcome to your pre-meeting briefing." },
      { speaker: "Jordan", text: "First up is the budget." },
    ], "t1");
    const spoken = spokenText();
    expect(spoken).toHaveLength(3);
    expect(spoken[0]).toContain("written by AI");
    expect(spoken[0]).toContain("synthetic voices");
    expect(spoken[1]).toBe("Welcome to your pre-meeting briefing.");
  });

  it("speaks it even when the script has been edited down to nothing", async () => {
    // Lines are editable in the podcast UI. An empty script must still not
    // produce audio that presents itself as anything other than synthetic.
    await generatePodcastAudio([], "t1");
    expect(spokenText()).toEqual([expect.stringContaining("written by AI")]);
  });

  it("does not mutate the caller's script", async () => {
    // The editor round-trips `lines`; a notice injected into it would show up
    // there as a line to delete.
    const lines = [{ speaker: "Alex" as const, text: "Only line." }];
    await generatePodcastAudio(lines, "t1");
    expect(lines).toEqual([{ speaker: "Alex", text: "Only line." }]);
  });
});

describe("podcast audio via the gateway", () => {
  it("routes to the gateway when aiModelTts is set, provenance first", async () => {
    ttsModel = "xai/grok-tts";
    await generatePodcastAudio([{ speaker: "Jordan", text: "First up is the budget." }], "t1");
    expect(synthesizeSpeech).not.toHaveBeenCalled();
    const calls = gatewaySpeech.mock.calls.map((c) => c[0]);
    expect(calls).toHaveLength(2);
    expect(calls[0].text).toContain("written by AI");
    expect(calls[0].model).toBe("xai/grok-tts");
    expect(calls[1]).toMatchObject({ voice: "eve", text: "First up is the budget." });
    // The workflow step has no request context: the district has to travel
    // with every line so the master AI switch check reads the right tenant.
    expect(calls.every((c) => c.tenantId === "t1")).toBe(true);
  });

  it("does not fall back to Google when the gateway call fails", async () => {
    ttsModel = "xai/grok-tts";
    gatewaySpeech.mockRejectedValueOnce(new Error("gateway down"));
    await expect(generatePodcastAudio([], "t1")).rejects.toThrow("gateway down");
    expect(synthesizeSpeech).not.toHaveBeenCalled();
  });
});
