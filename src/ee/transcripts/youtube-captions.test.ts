import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The YouTube input used to accept any URL, queue a job, and let a captionless
 * video surface as a failure email ten minutes later. The pre-flight below is
 * what moved that answer forward to the dialog.
 *
 * Two things are load-bearing here. That "no captions" is reported as exactly
 * that rather than as a generic failure — the dialog's whole behaviour hangs
 * off telling that case apart from a real error. And that an ordinary
 * transcript fetch never reaches the metered generation endpoint: that path is
 * billed per minute of video and skips the retention guarantees this repo
 * asserts elsewhere (AI Gateway zeroDataRetention, Deepgram mipOptOut), so
 * nothing in the product wires it up. The generation tests below cover a
 * capability the client keeps but the product does not call; see the header of
 * ./supadata.ts.
 */
const settings: Record<string, string | null> = { supadataApiKey: "test-key" };
vi.mock("@/lib/settings", () => ({
  getPlatformSetting: async (k: string) => settings[k] ?? null,
}));

const { checkYoutubeCaptions, fetchYoutubeTranscript, SupadataError } = await import("./supadata");

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Every URL this test's fetch mock was called with, in order. */
function requestedUrls(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[0]));
}

beforeEach(() => {
  fetchMock.mockReset();
  settings.supadataApiKey = "test-key";
});

describe("checkYoutubeCaptions", () => {
  it("reports captions from a native transcript read, not from metadata", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ lang: "en", content: "Call to order." }));

    const check = await checkYoutubeCaptions("https://youtube.com/watch?v=abc");

    expect(check).toMatchObject({ hasCaptions: true, languages: ["en"] });
    const url = requestedUrls()[0]!;
    expect(url).toContain("/v1/transcript");
    expect(url).toContain("mode=native");
    // The deprecated endpoint whose metadata no longer carries the answer.
    expect(url).not.toContain("/youtube/video");
    // A video with captions costs exactly one call — no metadata lookup for
    // facts only the "no captions" message reads.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports no captions only when Supadata says transcript-unavailable", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "transcript-unavailable" }, 206))
      .mockResolvedValueOnce(jsonResponse({ id: "abc", title: "Board Meeting", duration: 90 }));

    const check = await checkYoutubeCaptions("https://youtube.com/watch?v=abc");

    expect(check.hasCaptions).toBe(false);
    expect(check.title).toBe("Board Meeting");
    // Partial minutes round up — the estimate must never read low.
    expect(check.generateCredits).toBe(4);
    expect(requestedUrls()[1]).toContain("/v1/metadata");
  });

  /**
   * The regression this file exists for.
   *
   * The check used to read `transcriptLanguages` off the metadata endpoint and
   * call an empty array "no captions". Supadata removed the field, so every
   * video came back captionless and the YouTube input died for everyone. An
   * unrecognised response must never be reported as a confident "no".
   */
  it("does not call a video captionless just because a field is missing", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "abc", title: "Board Meeting" }));

    const check = await checkYoutubeCaptions("https://youtube.com/watch?v=abc").catch((e) => e);

    if (check instanceof SupadataError) {
      // Throwing is fine: the route turns it into "unknown" and lets the run
      // through. Silently answering `false` is what must not happen.
      expect(check.code).not.toBe("transcript-unavailable");
    } else {
      expect(check.hasCaptions).toBe(true);
    }
  });

  it("treats a queued job as captions present without waiting for it", async () => {
    // A long video answers with a job id. The job being accepted is itself the
    // caption answer, and the dialog must not block polling for text it throws
    // away.
    fetchMock.mockResolvedValueOnce(jsonResponse({ jobId: "job-1" }));

    const check = await checkYoutubeCaptions("https://youtube.com/watch?v=abc");

    expect(check.hasCaptions).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requestedUrls().some((u) => u.includes("/v1/transcript/job-1"))).toBe(false);
  });

  it("does not spend a generation call while checking", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ lang: "en", content: "Call to order." }));
    await checkYoutubeCaptions("https://youtube.com/watch?v=abc");
    expect(requestedUrls().some((u) => u.includes("mode=auto"))).toBe(false);
    expect(requestedUrls().some((u) => u.includes("mode=generate"))).toBe(false);
  });

  it("propagates a quota failure instead of reporting no captions", async () => {
    // Out of credits is not an answer about this video. Reporting it as "no
    // captions" would send the requester off to re-record their audio.
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "limit-exceeded" }, 429));
    await expect(checkYoutubeCaptions("https://youtube.com/watch?v=abc")).rejects.toMatchObject({
      code: "quota",
    });
  });

  it("distinguishes a missing video from a missing transcript", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "not-found" }, 404));
    await expect(checkYoutubeCaptions("https://youtube.com/watch?v=gone")).rejects.toMatchObject({
      code: "not-found",
    });
  });

  it("still answers when the metadata lookup for the message fails", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "transcript-unavailable" }, 206))
      .mockResolvedValueOnce(jsonResponse({ error: "boom" }, 500));

    const check = await checkYoutubeCaptions("https://youtube.com/watch?v=abc");

    expect(check.hasCaptions).toBe(false);
    expect(check.durationSeconds).toBeNull();
  });

  it("fails as unconfigured rather than calling out with no key", async () => {
    settings.supadataApiKey = null;
    await expect(checkYoutubeCaptions("https://youtube.com/watch?v=abc")).rejects.toMatchObject({
      code: "not-configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("fetchYoutubeTranscript", () => {
  it("reads native captions without asking for generation", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        lang: "en",
        content: [{ text: "Call to order.", offset: 0, duration: 2000 }],
      })
    );

    const result = await fetchYoutubeTranscript("https://youtube.com/watch?v=abc");

    expect(result.text).toBe("Call to order.");
    expect(result.segments).toEqual([{ start: 0, end: 2, text: "Call to order." }]);
    const url = requestedUrls()[0]!;
    expect(url).toContain("/v1/transcript");
    // mode is stated, never left to the endpoint's default: on the universal
    // endpoint an omitted mode is the server's choice, and this call must
    // never fall through to metered ASR by accident.
    expect(url).toContain("mode=native");
    expect(url).not.toContain("mode=auto");
    // Segments, not flat text — the timestamps are the point.
    expect(url).not.toContain("text=true");
  });

  it("turns Supadata's 206 into transcript-unavailable, not an empty transcript", async () => {
    // 206 passes `response.ok`, so this used to fall through the JSON parse and
    // reach the requester as "Supadata returned an empty transcript".
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "transcript-unavailable" }, 206));

    const err = await fetchYoutubeTranscript("https://youtube.com/watch?v=abc").catch((e) => e);
    expect(err).toBeInstanceOf(SupadataError);
    expect(err.code).toBe("transcript-unavailable");
  });

  it("only reaches the metered endpoint when generation was asked for", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ lang: "en", content: "Call to order." }));

    await fetchYoutubeTranscript("https://youtube.com/watch?v=abc", { generate: true });

    const url = requestedUrls()[0]!;
    expect(url).toContain("/v1/transcript");
    // auto, not generate: consent was to the ceiling price, and auto still
    // takes native captions for one credit if the pre-flight was stale.
    expect(url).toContain("mode=auto");
  });

  it("polls an async generation job to completion", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ jobId: "job-1" }))
      .mockResolvedValueOnce(jsonResponse({ status: "active" }))
      .mockResolvedValueOnce(
        jsonResponse({
          status: "completed",
          result: { lang: "en", content: [{ text: "Motion carries.", offset: 1000, duration: 1000 }] },
        })
      );

    vi.useFakeTimers();
    try {
      const pending = fetchYoutubeTranscript("https://youtube.com/watch?v=abc", {
        generate: true,
        timeBudgetMs: 60_000,
      });
      await vi.advanceTimersByTimeAsync(20_000);
      const result = await pending;
      expect(result.text).toBe("Motion carries.");
    } finally {
      vi.useRealTimers();
    }

    expect(requestedUrls()[2]).toContain("/v1/transcript/job-1");
  });

  it("gives up on a generation job that outruns its budget", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ jobId: "job-1" }))
      // A fresh Response per poll — a body can only be read once.
      .mockImplementation(async () => jsonResponse({ status: "active" }));

    vi.useFakeTimers();
    try {
      const pending = fetchYoutubeTranscript("https://youtube.com/watch?v=abc", {
        generate: true,
        timeBudgetMs: 12_000,
      });
      const settled = pending.catch((e) => e);
      await vi.advanceTimersByTimeAsync(60_000);
      const err = await settled;
      expect(err).toBeInstanceOf(SupadataError);
      expect(err.message).toMatch(/longer than/);
    } finally {
      vi.useRealTimers();
    }
  });
});
