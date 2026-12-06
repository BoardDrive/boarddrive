import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: vi.fn() }) }));
vi.mock("@/app/(app)/meetings/[id]/edit/meeting-builder-chunk", () => ({
  meetingBuilderChunk: { load: vi.fn(), get: vi.fn() },
}));

import {
  consumeMeetingEditData,
  fetchMeetingEditData,
  peekMeetingEditData,
  prefetchMeetingEditData,
} from "./use-meeting-edit-prefetch";
import { markTenantDataMutated, resetTenantDataFreshness } from "./tenant-data-freshness";

function stubEditData() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          meeting: { id: "m1", date: "2026-11-05", sections: [] },
          toolsConfig: {},
        },
      }),
    })),
  );
}

/** Let a fire-and-forget prefetch's promise chain settle. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("meeting edit-data cache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetTenantDataFreshness();
    consumeMeetingEditData("m1");
    stubEditData();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    resetTenantDataFreshness();
    consumeMeetingEditData("m1");
  });

  it("serves a hover prefetch to the click that follows it", async () => {
    prefetchMeetingEditData("", "m1");
    await settle();
    expect(peekMeetingEditData("m1")).not.toBeNull();
  });

  it("does not leave the loader's own answer behind for the next visit", async () => {
    // The loader consumes on mount, then its fetch resolves and startFetch
    // caches the answer. Returning from the item editor inside the TTL used to
    // hydrate from that pre-move copy.
    const result = await fetchMeetingEditData("", "m1");
    expect(result.ok).toBe(true);
    expect(peekMeetingEditData("m1")).toBeNull();
  });

  it("refuses a cached payload once a write has happened since it was requested", async () => {
    prefetchMeetingEditData("", "m1");
    await settle();
    vi.advanceTimersByTime(10);
    markTenantDataMutated({ defer: true });
    expect(peekMeetingEditData("m1")).toBeNull();
  });

  it("still serves a payload requested after the last write", async () => {
    markTenantDataMutated({ defer: true });
    vi.advanceTimersByTime(10);
    prefetchMeetingEditData("", "m1");
    await settle();
    expect(peekMeetingEditData("m1")).not.toBeNull();
  });

  it("serves a payload requested in the same instant its save finished", async () => {
    // Leaving the item editor: the save's response is recorded, and the very
    // next line asks for the agenda. Same millisecond; the write is in it.
    markTenantDataMutated({ defer: true });
    prefetchMeetingEditData("", "m1");
    await settle();
    expect(peekMeetingEditData("m1")).not.toBeNull();
  });

  it("does not join a request that was sent before a write", async () => {
    // A hover asks for the agenda, then a save lands while it is in flight.
    // The loader must not hydrate from that answer.
    const releases: (() => void)[] = [];
    const fetchMock = vi.fn(async () => {
      await new Promise<void>((resolve) => releases.push(resolve));
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { meeting: { id: "m1", date: "2026-11-05", sections: [] }, toolsConfig: {} } }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);
    prefetchMeetingEditData("", "m1");
    vi.advanceTimersByTime(10);
    markTenantDataMutated({ defer: true });
    vi.advanceTimersByTime(10);
    const loading = fetchMeetingEditData("", "m1");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    releases.forEach((release) => release());
    await settle();
    expect((await loading).ok).toBe(true);
  });
});
