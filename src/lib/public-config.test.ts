import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { getPublicConfig, invalidatePublicConfig } from "./public-config";

/**
 * The sharing rules behind /api/config/public.
 *
 * That endpoint was 38% of production traffic — 207 requests of 538 in one
 * window — because thirteen call sites each ran their own fetch against a
 * no-store route, and one of them ran per archive tile inside a .map(). The
 * dedupe below is what collapses that, and its failure mode is silent: the app
 * keeps working, it just quietly goes back to N requests per page.
 */

const CONFIG = { googleDriveConfigured: true, features: {} };

function stubFetch(status = 200, body: unknown = CONFIG) {
  const fn = vi.fn(async (url: string) => ({
    ok: status >= 200 && status < 300,
    status,
    url,
    json: async () => body,
  }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(() => {
  invalidatePublicConfig();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getPublicConfig", () => {
  it("collapses concurrent callers into a single request", async () => {
    const fetchMock = stubFetch();
    // Twenty archive tiles mounting in the same pass.
    const results = await Promise.all(
      Array.from({ length: 20 }, () => getPublicConfig("/lhs"))
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r?.googleDriveConfigured === true)).toBe(true);
  });

  it("serves a later caller from cache instead of refetching", async () => {
    const fetchMock = stubFetch();
    await getPublicConfig("/lhs");
    await getPublicConfig("/lhs");
    await getPublicConfig("/lhs");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refetches after the cache is invalidated", async () => {
    const fetchMock = stubFetch();
    await getPublicConfig("/lhs");
    invalidatePublicConfig();
    await getPublicConfig("/lhs");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps tenants apart — a different prefix is a different payload", async () => {
    const fetchMock = stubFetch();
    await getPublicConfig("/lhs");
    await getPublicConfig("/other");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toContain("/lhs/");
    expect(fetchMock.mock.calls[1][0]).toContain("/other/");
  });

  it("returns null on a rejected response and does not cache it", async () => {
    const fetchMock = stubFetch(401, { error: "Authentication required" });
    expect(await getPublicConfig("/lhs")).toBeNull();
    // A 401 must not poison the cache — the same visitor signing in should get
    // a real answer rather than a remembered refusal.
    expect(await getPublicConfig("/lhs")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns null when the request throws outright", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string) => {
        throw new Error("network down");
      })
    );
    expect(await getPublicConfig("/lhs")).toBeNull();
  });
});
