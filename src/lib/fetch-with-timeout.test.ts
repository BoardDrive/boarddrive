import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchDataWithTimeout,
  loadWithRetry,
  type LoadResult,
} from "@/lib/fetch-with-timeout";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("fetchDataWithTimeout", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("returns the `data` field of a 2xx answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ data: { id: "m1" } })));
    await expect(fetchDataWithTimeout("/api/x")).resolves.toEqual({
      ok: true,
      data: { id: "m1" },
    });
  });

  it("passes an abort signal to fetch", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({ data: 1 })
    );
    vi.stubGlobal("fetch", fetchMock);
    await fetchDataWithTimeout("/api/x");
    expect(fetchMock.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("reads 404 as notfound, so the caller does not retry", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ error: "nope" }, 404)));
    await expect(fetchDataWithTimeout("/api/x")).resolves.toEqual({
      ok: false,
      reason: "notfound",
    });
  });

  it.each([401, 403])("reads %i as forbidden", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ error: "no" }, status)));
    await expect(fetchDataWithTimeout("/api/x")).resolves.toEqual({
      ok: false,
      reason: "forbidden",
    });
  });

  it.each([400, 500, 503])("reads %i as a retryable error", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ data: 1 }, status)));
    await expect(fetchDataWithTimeout("/api/x")).resolves.toEqual({
      ok: false,
      reason: "error",
    });
  });

  it("treats a 2xx with no data as an error rather than a success", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ other: true })));
    await expect(fetchDataWithTimeout("/api/x")).resolves.toEqual({
      ok: false,
      reason: "error",
    });
  });

  it("treats a JSON body of null as an error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(null)));
    await expect(fetchDataWithTimeout("/api/x")).resolves.toEqual({
      ok: false,
      reason: "error",
    });
  });

  it("treats a malformed body as an error instead of throwing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>", { status: 200 }))
    );
    await expect(fetchDataWithTimeout("/api/x")).resolves.toEqual({
      ok: false,
      reason: "error",
    });
  });

  it("treats a network failure as an error instead of throwing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      })
    );
    await expect(fetchDataWithTimeout("/api/x")).resolves.toEqual({
      ok: false,
      reason: "error",
    });
  });

  it("aborts a request that never answers and reports a retryable error", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            signal = init?.signal ?? undefined;
            signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError"))
            );
          })
      )
    );

    const pending = fetchDataWithTimeout("/api/x", 5_000);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    await expect(pending).resolves.toEqual({ ok: false, reason: "error" });
  });

  it("clears its timer once the request settles", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ data: 1 })));
    await fetchDataWithTimeout("/api/x", 5_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("loadWithRetry", () => {
  const ok: LoadResult<string> = { ok: true, data: "agenda" };
  const err: LoadResult<string> = { ok: false, reason: "error" };
  const notfound: LoadResult<string> = { ok: false, reason: "notfound" };
  const forbidden: LoadResult<string> = { ok: false, reason: "forbidden" };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns a first-try success without waiting", async () => {
    const attempt = vi.fn(async () => ok);
    await expect(loadWithRetry(attempt)).resolves.toEqual(ok);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["notfound", notfound],
    ["forbidden", forbidden],
  ])("does not retry %s — the answer cannot change", async (_name, result) => {
    const attempt = vi.fn(async () => result);
    await expect(loadWithRetry(attempt)).resolves.toEqual(result);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("retries a transient error after each backoff and stops on success", async () => {
    const attempt = vi
      .fn<() => Promise<LoadResult<string>>>()
      .mockResolvedValueOnce(err)
      .mockResolvedValueOnce(err)
      .mockResolvedValueOnce(ok);

    const pending = loadWithRetry(attempt, () => false, [1_000, 2_000]);
    await vi.advanceTimersByTimeAsync(0);
    expect(attempt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(attempt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempt).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(attempt).toHaveBeenCalledTimes(3);
    await expect(pending).resolves.toEqual(ok);
  });

  it("gives up after one attempt per backoff entry and returns the last error", async () => {
    const attempt = vi.fn(async () => err);
    const pending = loadWithRetry(attempt, () => false, [10, 20, 30]);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual(err);
    expect(attempt).toHaveBeenCalledTimes(4);
  });

  it("stops retrying once a retry answers notfound", async () => {
    const attempt = vi
      .fn<() => Promise<LoadResult<string>>>()
      .mockResolvedValueOnce(err)
      .mockResolvedValueOnce(notfound);
    const pending = loadWithRetry(attempt, () => false, [10, 20, 30]);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual(notfound);
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it("makes no attempt after the caller cancels during the backoff", async () => {
    let cancelled = false;
    const attempt = vi.fn(async () => err);
    const pending = loadWithRetry(attempt, () => cancelled, [1_000]);
    await vi.advanceTimersByTimeAsync(500);
    cancelled = true;
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual(err);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("does not start a backoff when already cancelled", async () => {
    const attempt = vi.fn(async () => err);
    await expect(loadWithRetry(attempt, () => true, [1_000])).resolves.toEqual(err);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("with no backoff entries, makes exactly one attempt", async () => {
    const attempt = vi.fn(async () => err);
    await expect(loadWithRetry(attempt, () => false, [])).resolves.toEqual(err);
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});
