import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Raw meeting audio is the largest single disclosure the AI features make, and
 * unlike every model call it does not transit the Vercel AI Gateway — so the
 * `zeroDataRetention` flag that ai/openai-compat.ts puts on LLM traffic cannot
 * reach it. The equivalent here is Deepgram's `mip_opt_out`, asserted per
 * request in ./audio.ts.
 *
 * These assertions are made against the request that actually goes out, not
 * against an options object handed to a library. The previous version of this
 * file did the latter and passed for months while `@ai-sdk/deepgram` silently
 * dropped `mipOptOut` — its transcription options schema has no such key.
 */
const settings: Record<string, string | null> = { deepgramApiKey: "test-key" };
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: async (k: string) => settings[k] ?? null,
}));

const { transcribeAudio, MAX_AUDIO_BYTES } = await import("./audio");

const deepgramResponse = {
  metadata: { duration: 2.5 },
  results: {
    channels: [
      {
        detected_language: "en",
        alternatives: [
          {
            transcript: "The board will now come to order.",
            words: [
              { word: "the", start: 0, end: 0.2 },
              { word: "board", start: 0.2, end: 0.6 },
            ],
          },
        ],
      },
    ],
  },
};

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
  new Response(JSON.stringify(deepgramResponse), { status: 200 })
);

/** The query string of the transcription request that was sent. */
function sentQuery(): URLSearchParams {
  const url = fetchMock.mock.calls[0]![0];
  expect(url.startsWith("https://api.deepgram.com/v1/listen?")).toBe(true);
  return new URL(url).searchParams;
}

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  settings.audioSttProvider = null;
  settings.audioSttModel = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("audio transcription asserts its own retention opt-out", () => {
  it("sends the Deepgram model-improvement opt-out on every request", async () => {
    await transcribeAudio({ audio: new Uint8Array([1, 2, 3]) });
    expect(sentQuery().get("mip_opt_out")).toBe("true");
  });

  it("keeps the opt-out when the model is reconfigured", async () => {
    // The model is a settings knob; the privacy flag is not. Changing one must
    // not be able to drop the other.
    settings.audioSttModel = "nova-2";
    await transcribeAudio({ audio: new Uint8Array([1, 2, 3]) });
    expect(sentQuery().get("model")).toBe("nova-2");
    expect(sentQuery().get("mip_opt_out")).toBe("true");
  });

  it("still carries the formatting options the minutes pipeline depends on", async () => {
    // Diarization and timestamps are what let minutes anchor motions to
    // speakers; asserting them here keeps the privacy fix from silently
    // costing transcript quality.
    await transcribeAudio({ audio: new Uint8Array([1, 2, 3]) });
    const q = sentQuery();
    for (const key of ["smart_format", "paragraphs", "punctuate", "diarize"]) {
      expect(q.get(key)).toBe("true");
    }
  });

  it("refuses an STT provider that has not answered the retention question", async () => {
    // The parameters are returned from the branch that picks the provider, so
    // an unrecognized provider cannot reach a vendor at all — rather than
    // reaching one with Deepgram's opt-out, or none.
    settings.audioSttProvider = "assemblyai";
    await expect(transcribeAudio({ audio: new Uint8Array([1]) })).rejects.toThrow(
      /Unsupported audioSttProvider/
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("audio transcription streams rather than buffers", () => {
  it("passes a stream through to the request body untouched", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array([1, 2, 3]));
        c.close();
      },
    });
    await transcribeAudio({ audio: stream, mimeType: "audio/mpeg", sizeBytes: 3 });
    const init = fetchMock.mock.calls[0]![1] as RequestInit & { duplex?: string };
    expect(init.body).toBe(stream);
    expect(init.duplex).toBe("half");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("audio/mpeg");
  });

  it("maps the response the way the pipeline expects", async () => {
    const result = await transcribeAudio({ audio: new Uint8Array([1]) });
    expect(result).toEqual({
      text: "The board will now come to order.",
      durationSeconds: 2.5,
      segments: [
        { start: 0, end: 0.2, text: "the" },
        { start: 0.2, end: 0.6, text: "board" },
      ],
    });
  });

  it("refuses a file larger than Deepgram accepts before sending a byte", async () => {
    const stream = new ReadableStream<Uint8Array>();
    await expect(
      transcribeAudio({ audio: stream, sizeBytes: MAX_AUDIO_BYTES + 1 })
    ).rejects.toThrow(/larger than/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces a provider error with its status", async () => {
    fetchMock.mockResolvedValueOnce(new Response("bad audio", { status: 400 }));
    await expect(transcribeAudio({ audio: new Uint8Array([1]) })).rejects.toThrow(
      /deepgram 400\): bad audio/
    );
  });
});
