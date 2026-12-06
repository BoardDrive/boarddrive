import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  readSettingsSnapshot,
  peekSettingsSnapshot,
  invalidateSettingsSnapshot,
} from "./settings-snapshot";

/**
 * The settings modal opens the same three panels the full pages do, but as a
 * lazily-loaded client component it has no server render to seed them from —
 * so each panel took the fetch path, and the modal remounts the panel body on
 * every tab change. Tabbing Settings → Meeting Tools → Settings was three
 * identical reads of a table with a handful of rows, each behind a
 * "Loading settings…" placeholder.
 *
 * What has to hold: one request for concurrent callers, a synchronous warm
 * read (that is what removes the flash rather than merely shortening it), and
 * an invalidation that actually fires on write — a cache that survives a save
 * paints pre-save values, which is worse than the fetch it replaced.
 */

const SNAPSHOT = { districtName: "Westfield", aiEnabled: "true" };

beforeEach(() => {
  invalidateSettingsSnapshot();
});

describe("settings snapshot sharing", () => {
  it("collapses concurrent callers onto one request", async () => {
    const fetcher = vi.fn(async () => SNAPSHOT);

    // Three panels mounting on the same tick, as a modal open does.
    const all = await Promise.all([
      readSettingsSnapshot("board", fetcher),
      readSettingsSnapshot("board", fetcher),
      readSettingsSnapshot("board", fetcher),
    ]);

    expect(fetcher).toHaveBeenCalledTimes(1);
    for (const r of all) expect(r).toEqual(SNAPSHOT);
  });

  it("serves a later mount from cache without a request", async () => {
    const fetcher = vi.fn(async () => SNAPSHOT);
    await readSettingsSnapshot("board", fetcher);
    await readSettingsSnapshot("board", fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("exposes the warm value synchronously, so a remount has nothing to wait for", async () => {
    const fetcher = vi.fn(async () => SNAPSHOT);
    expect(peekSettingsSnapshot("board")).toBeNull();

    await readSettingsSnapshot("board", fetcher);

    // No await: this is the read a panel does during render.
    expect(peekSettingsSnapshot("board")).toEqual(SNAPSHOT);
  });

  it("does not serve one district's settings to another", async () => {
    const fetcher = vi.fn(async () => SNAPSHOT);
    await readSettingsSnapshot("board", fetcher);

    expect(peekSettingsSnapshot("other")).toBeNull();
    await readSettingsSnapshot("other", fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe("invalidation", () => {
  it("forces a refetch, so a save is not painted over by stale values", async () => {
    const fetcher = vi.fn(async () => SNAPSHOT);
    await readSettingsSnapshot("board", fetcher);

    invalidateSettingsSnapshot();

    expect(peekSettingsSnapshot("board")).toBeNull();
    await readSettingsSnapshot("board", fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("caches nothing when the request fails, so the next mount retries", async () => {
    const failing = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(readSettingsSnapshot("board", failing)).rejects.toThrow("offline");

    expect(peekSettingsSnapshot("board")).toBeNull();

    const ok = vi.fn(async () => SNAPSHOT);
    expect(await readSettingsSnapshot("board", ok)).toEqual(SNAPSHOT);
  });
});
