import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MUTATION_REFRESH_DEBOUNCE_MS,
  flushTenantDataMutations,
  hasPendingTenantDataRefresh,
  isWriteMethod,
  markTenantDataMutated,
  resetTenantDataFreshness,
  setCacheRefresher,
} from "./tenant-data-freshness";

describe("isWriteMethod", () => {
  it("treats a missing method as the GET default", () => {
    expect(isWriteMethod(undefined)).toBe(false);
  });

  it("ignores reads", () => {
    expect(isWriteMethod("GET")).toBe(false);
    expect(isWriteMethod("HEAD")).toBe(false);
  });

  it("recognises writes regardless of casing", () => {
    for (const m of ["POST", "put", "Patch", "DELETE"]) {
      expect(isWriteMethod(m)).toBe(true);
    }
  });
});

describe("markTenantDataMutated", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetTenantDataFreshness();
  });

  afterEach(() => {
    resetTenantDataFreshness();
    vi.useRealTimers();
  });

  it("invalidates once the debounce window elapses", () => {
    const refresh = vi.fn();
    setCacheRefresher(refresh);

    markTenantDataMutated();
    expect(refresh).not.toHaveBeenCalled();

    vi.advanceTimersByTime(MUTATION_REFRESH_DEBOUNCE_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("collapses an autosave burst into a single invalidation", () => {
    const refresh = vi.fn();
    setCacheRefresher(refresh);

    // The item editor autosaves on a 1s idle timer; typing for a while fires
    // several saves well inside the coalescing window.
    for (let i = 0; i < 5; i++) {
      markTenantDataMutated();
      vi.advanceTimersByTime(MUTATION_REFRESH_DEBOUNCE_MS / 2);
    }
    expect(refresh).not.toHaveBeenCalled();

    vi.advanceTimersByTime(MUTATION_REFRESH_DEBOUNCE_MS);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not invalidate when nothing was mutated", () => {
    const refresh = vi.fn();
    setCacheRefresher(refresh);

    vi.advanceTimersByTime(MUTATION_REFRESH_DEBOUNCE_MS * 3);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("holds a mutation that lands before a router is registered", () => {
    markTenantDataMutated();
    vi.advanceTimersByTime(MUTATION_REFRESH_DEBOUNCE_MS);

    const refresh = vi.fn();
    setCacheRefresher(refresh);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps a pending mutation across a router swap", () => {
    setCacheRefresher(vi.fn());
    markTenantDataMutated();
    // Unmount before the window elapses — the invalidation must not be lost.
    setCacheRefresher(null);
    vi.advanceTimersByTime(MUTATION_REFRESH_DEBOUNCE_MS);

    const next = vi.fn();
    setCacheRefresher(next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("does not start a clock for a deferred mark", () => {
    const refresh = vi.fn();
    setCacheRefresher(refresh);

    // The editors autosave once per typing pause. Deferred, that must not cost
    // an RSC render of the chrome each time.
    markTenantDataMutated({ defer: true });
    vi.advanceTimersByTime(MUTATION_REFRESH_DEBOUNCE_MS * 10);
    expect(refresh).not.toHaveBeenCalled();
    expect(hasPendingTenantDataRefresh()).toBe(true);
  });

  it("pays a deferred mark on the way out", () => {
    const refresh = vi.fn();
    setCacheRefresher(refresh);

    markTenantDataMutated({ defer: true });
    flushTenantDataMutations();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(hasPendingTenantDataRefresh()).toBe(false);
  });

  it("does not let a router registering cash in a deferred mark", () => {
    // Pending with no timer is also what an elapsed window looks like, which
    // is why the two are tracked apart — a deferred mark waits for navigation,
    // not for the next component to hand over a router.
    markTenantDataMutated({ defer: true });

    const refresh = vi.fn();
    setCacheRefresher(refresh);
    expect(refresh).not.toHaveBeenCalled();

    flushTenantDataMutations();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps an armed mark's clock when a deferred one follows", () => {
    const refresh = vi.fn();
    setCacheRefresher(refresh);

    markTenantDataMutated();
    vi.advanceTimersByTime(MUTATION_REFRESH_DEBOUNCE_MS / 2);
    // A deferred write must not push out an invalidation already on the clock.
    markTenantDataMutated({ defer: true });
    vi.advanceTimersByTime(MUTATION_REFRESH_DEBOUNCE_MS / 2);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("flushes early when asked (tab hidden)", () => {
    const refresh = vi.fn();
    setCacheRefresher(refresh);

    markTenantDataMutated();
    flushTenantDataMutations();
    expect(refresh).toHaveBeenCalledTimes(1);

    // The cancelled timer must not fire a second time.
    vi.advanceTimersByTime(MUTATION_REFRESH_DEBOUNCE_MS * 2);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
