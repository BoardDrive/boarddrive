import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The unit tests in ./dispatch.test.ts prove the tracker collects what it is
 * told. This file proves the provider layer actually tells it — that a real
 * generation function, called through the real gatewayOptions(), reports the
 * model it was configured with.
 *
 * That link is the whole design: the model is recorded because every dispatch
 * must pass through the one function carrying the zero-retention flags. A
 * refactor that routed around gatewayOptions would still typecheck and still
 * pass every other test, and would silently stop populating the audit column.
 */
const create = vi.fn(async (_body: unknown) => ({
  choices: [{ message: { content: '{"fileName":"Budget memo","description":"A memo about the budget."}' } }],
  usage: { prompt_tokens: 10, completion_tokens: 5 },
}));

vi.mock("openai", () => ({
  default: class {
    chat = { completions: { create } };
  },
}));

const settings: Record<string, string | null> = {
  aiApiKey: "test-key",
  aiModel: "anthropic/claude-sonnet-4.6",
  aiModelLite: "anthropic/claude-haiku-4.5",
  // Stale per-surface settings a deployment may still hold. They are no longer
  // read: file naming and the command panel follow the lite model.
  aiModelCommand: "anthropic/claude-sonnet-4.6",
  aiModelNaming: "openai/gpt-oss-120b",
};
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: async (k: string) => settings[k] ?? null,
  getTenantSetting: async () => null,
}));
vi.mock("@/lib/ai-settings", () => ({
  isAiEnabled: async () => true,
  AiDisabledError: class extends Error {},
}));
vi.mock("./prompts", () => ({ getPrompt: async () => "Name this: {{typedDescription}}" }));
vi.mock("./reporting-tags", () => ({ buildGatewayReporting: async () => ({}) }));

const { nameFromTypedDescription, interpretCommand, rankHelpTopics, warmHelpAnswer, synthesizeSpeechViaGateway } = await import(
  "./openai-compat"
);
const { withAiDispatchTracking } = await import("./dispatch");

beforeEach(() => create.mockClear());

/** The gateway options actually sent with the request. */
function sentGatewayOptions() {
  const body = create.mock.calls[0]![0] as {
    model: string;
    providerOptions: { gateway: Record<string, unknown> };
  };
  return { model: body.model, gateway: body.providerOptions.gateway };
}

describe("the provider layer reports what it dispatched", () => {
  it("reports the configured model for a real generation call", async () => {
    const { dispatch } = await withAiDispatchTracking(() =>
      nameFromTypedDescription("A memo about next year's budget.")
    );
    expect(dispatch).toEqual({
      provider: "vercel-ai-gateway",
      model: "anthropic/claude-haiku-4.5",
    });
  });

  it("sends file naming on the lite model, ignoring a stale aiModelNaming", async () => {
    await nameFromTypedDescription("A memo about next year's budget.");
    expect(sentGatewayOptions().model).toBe(settings.aiModelLite);
  });

  it("reads a JSON object out of a conversational wrapper", async () => {
    // Nothing sets response_format, so a model that answers "Sure! {...}"
    // parses or doesn't depending on the parser. This surface is the one
    // pointed at unfamiliar models, so it takes the tolerant path.
    create.mockResolvedValueOnce({
      choices: [
        {
          message: {
            content:
              'Sure — here is the JSON you asked for:\n{"fileName":"Budget memo","description":"A memo about the budget."}\nLet me know if you need anything else.',
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
    const parsed = await nameFromTypedDescription("A memo about next year's budget.");
    expect(parsed).toEqual({ fileName: "Budget memo", description: "A memo about the budget." });
  });

  it("reports the model that was actually sent, not a guess at the tier", async () => {
    // The recorded value and the dispatched value have to be the same string.
    // A feature -> tier lookup could disagree with the request; this cannot.
    const { dispatch } = await withAiDispatchTracking(() =>
      nameFromTypedDescription("A memo about next year's budget.")
    );
    expect(dispatch!.model).toBe(sentGatewayOptions().model);
  });

  it("still carries both privacy flags on the request it recorded", async () => {
    // gatewayOptions grew an argument. The flags it exists to carry are the
    // reason a dispatch cannot route around it, so they are asserted here too.
    await withAiDispatchTracking(() => nameFromTypedDescription("A memo."));
    expect(sentGatewayOptions().gateway).toMatchObject({
      zeroDataRetention: true,
      disallowPromptTraining: true,
    });
  });

  it("sends the command panel on the lite model, ignoring a stale aiModelCommand", async () => {
    create.mockResolvedValueOnce({
      choices: [{ message: { content: '{"command":"unknown","reply":"n/a"}' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
    await interpretCommand({
      utterance: "create a meeting next Tuesday",
      verbs: [{ id: "create_meeting", hint: "Schedule a meeting." }],
      today: "2026-08-29",
    });
    expect(sentGatewayOptions().model).toBe(settings.aiModelLite);
  });

  it("reports nothing when the model is never reached", async () => {
    // nameFromTypedDescription short-circuits on empty input without calling
    // the provider. An empty model column is the truthful record of that.
    const { dispatch } = await withAiDispatchTracking(() => nameFromTypedDescription("   "));
    expect(create).not.toHaveBeenCalled();
    expect(dispatch).toBeNull();
  });
});

describe("help ranking goes through the same choke point", () => {
  const rankCtx = {
    question: "how do I take the agenda back down?",
    topics: [
      { id: "publish-agenda", title: "Publishing", keywords: [], roles: ["SUPERUSER" as const], body: "b" },
      { id: "unpublish", title: "Unpublishing", keywords: [], roles: ["SUPERUSER" as const], body: "b" },
    ],
  };
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    new Response(
      JSON.stringify({
        model: "typesafe-ai/jev",
        answers: { article: { type: "choice", choice: "unpublish", confidence: 0.9, probabilities: { unpublish: 0.9, "publish-agenda": 0.08, __none__: 0.02 } } },
        usage: { input_tokens: 100, output_tokens: 0 },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
  );

  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    delete settings.aiModelDecision;
  });

  it("runs on the decision model's default when nothing is set", async () => {
    await rankHelpTopics(rankCtx);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init!.body)).model).toBe("typesafe-ai/jev");
  });

  it("runs on the configured decision model", async () => {
    settings.aiModelDecision = "typesafe-ai/other";
    await rankHelpTopics(rankCtx);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init!.body)).model).toBe("typesafe-ai/other");
  });

  it("sends both privacy flags, reports the model, and returns the ranking", async () => {
    const { result, dispatch } = await withAiDispatchTracking(() => rankHelpTopics(rankCtx));
    expect(result).toEqual({
      scored: [
        { id: "unpublish", p: 0.9 },
        { id: "publish-agenda", p: 0.08 },
      ],
      none: 0.02,
    });
    expect(dispatch).toEqual({ provider: "vercel-ai-gateway", model: "typesafe-ai/jev" });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://ai-gateway.vercel.sh/typesafe/v1/systemone");
    const body = JSON.parse(String(init!.body));
    expect(body.model).toBe("typesafe-ai/jev");
    expect(body.providerOptions.gateway).toMatchObject({
      zeroDataRetention: true,
      disallowPromptTraining: true,
    });
  });

  it("falls back to null rather than throwing when the gateway refuses", async () => {
    fetchMock.mockResolvedValueOnce(new Response("no access", { status: 403 }));
    await expect(rankHelpTopics(rankCtx)).resolves.toBeNull();
  });
});

describe("the help warm-up", () => {
  it("reads settings only: no model call, nothing dispatched", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    create.mockClear();
    const { dispatch } = await withAiDispatchTracking(() => warmHelpAnswer());
    expect(create).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dispatch).toBeNull();
  });
});

describe("podcast speech goes through the same choke point", () => {
  // The gateway has no OpenAI-compatible /v1/audio/speech — the OpenAI
  // client's audio.speech.create() 404'd every podcast run there. Speech is
  // its own endpoint, with the model in a header and base64 audio in JSON.
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    new Response(JSON.stringify({ audio: Buffer.from("mp3-bytes").toString("base64"), warnings: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  );

  beforeEach(() => {
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("calls the speech-model endpoint with both privacy flags and decodes the audio", async () => {
    const { result, dispatch } = await withAiDispatchTracking(() =>
      synthesizeSpeechViaGateway({ model: "xai/grok-tts", voice: "rex", text: "Hello board.", tenantId: "t1" })
    );
    expect(result.toString()).toBe("mp3-bytes");
    expect(dispatch).toEqual({ provider: "vercel-ai-gateway", model: "xai/grok-tts" });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://ai-gateway.vercel.sh/v4/ai/speech-model");
    expect((init!.headers as Record<string, string>)["ai-model-id"]).toBe("xai/grok-tts");
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ text: "Hello board.", voice: "rex", outputFormat: "mp3" });
    expect(body.providerOptions.gateway).toMatchObject({
      zeroDataRetention: true,
      disallowPromptTraining: true,
    });
  });

  it("throws with the gateway's status so the workflow step fails loudly", async () => {
    fetchMock.mockResolvedValueOnce(new Response("not found", { status: 404 }));
    await expect(
      synthesizeSpeechViaGateway({ model: "xai/grok-tts", voice: "rex", text: "x", tenantId: "t1" })
    ).rejects.toThrow(/404/);
  });
});
