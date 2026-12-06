import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAskStatusCache, peekAskStatus, readAskStatus } from "./ask-status-cache";

const fetchMock = vi.fn();

function answer(body: unknown, ok = true) {
  return Promise.resolve({ ok, status: ok ? 200 : 500, json: () => Promise.resolve(body) });
}

describe("ask status cache", () => {
  beforeEach(() => {
    clearAskStatusCache();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("asks once and answers later opens from memory", async () => {
    fetchMock.mockReturnValue(answer({ status: "available" }));
    expect(peekAskStatus("/board", "a1")).toBeUndefined();
    expect(await readAskStatus("/board", "a1")).toBe("available");
    expect(peekAskStatus("/board", "a1")).toBe("available");
    expect(await readAskStatus("/board", "a1")).toBe("available");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe("/board/api/attachments/a1/ask/status");
  });

  it("shares one request between lookups made at the same time", async () => {
    fetchMock.mockReturnValue(answer({ status: "available" }));
    await Promise.all([readAskStatus("/board", "a1"), readAskStatus("/board", "a1")]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("keeps a no as well as a yes", async () => {
    fetchMock.mockReturnValueOnce(answer({ status: "hidden" }));
    fetchMock.mockReturnValueOnce(answer({ status: "unavailable", reason: "no-consent" }));
    fetchMock.mockReturnValueOnce(answer({ status: "unavailable", reason: "unsupported" }));
    expect(await readAskStatus("", "a1")).toBeNull();
    expect(await readAskStatus("", "a2")).toBe("no-consent");
    expect(await readAskStatus("", "a3")).toBeNull();
    expect(peekAskStatus("", "a1")).toBeNull();
  });

  it("does not keep a failure, so the next open asks again", async () => {
    fetchMock.mockReturnValueOnce(answer({}, false));
    expect(await readAskStatus("", "a1")).toBeNull();
    expect(peekAskStatus("", "a1")).toBeUndefined();
    fetchMock.mockReturnValueOnce(answer({ status: "available" }));
    expect(await readAskStatus("", "a1")).toBe("available");
  });

  it("forgets an answer after a few minutes", async () => {
    vi.useFakeTimers();
    fetchMock.mockReturnValue(answer({ status: "available" }));
    await readAskStatus("", "a1");
    vi.advanceTimersByTime(6 * 60 * 1000);
    expect(peekAskStatus("", "a1")).toBeUndefined();
  });
});
