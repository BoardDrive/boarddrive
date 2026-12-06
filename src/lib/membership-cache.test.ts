import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBERSHIP_CACHE_TTL_MS } from "./constants";
import {
  evictCachedMembership,
  getCachedMembership,
  membershipCacheSize,
  resetMembershipCache,
  setCachedMembership,
} from "./membership-cache";

const member = {
  id: "u1",
  name: "Ada",
  email: "ada@example.edu",
  role: "STAFF" as const,
  passwordChangedAt: null,
};

describe("membership cache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMembershipCache();
  });

  afterEach(() => {
    resetMembershipCache();
    vi.useRealTimers();
  });

  it("asks the database when it has never resolved this user", () => {
    expect(getCachedMembership("t1", "u1")).toBeNull();
  });

  it("serves a membership it resolved inside the window", () => {
    setCachedMembership("t1", "u1", member);
    vi.advanceTimersByTime(MEMBERSHIP_CACHE_TTL_MS - 1);
    expect(getCachedMembership("t1", "u1")).toEqual(member);
  });

  it("goes back to the database once the window elapses", () => {
    setCachedMembership("t1", "u1", member);
    vi.advanceTimersByTime(MEMBERSHIP_CACHE_TTL_MS);
    // The TTL is the only real guarantee that a demotion or removal is seen,
    // so it must expire on the boundary rather than merely eventually.
    expect(getCachedMembership("t1", "u1")).toBeNull();
  });

  it("keeps one tenant's answer out of another's", () => {
    // Membership is per tenant database — the same user id in two districts is
    // two different questions, and one must never answer the other.
    setCachedMembership("t1", "u1", member);
    expect(getCachedMembership("t2", "u1")).toBeNull();
  });

  it("forgets a user a route just changed", () => {
    setCachedMembership("t1", "u1", member);
    evictCachedMembership("t1", "u1");
    expect(getCachedMembership("t1", "u1")).toBeNull();
  });

  it("evicts only the named user", () => {
    setCachedMembership("t1", "u1", member);
    setCachedMembership("t1", "u2", { ...member, id: "u2" });
    evictCachedMembership("t1", "u1");
    expect(getCachedMembership("t1", "u2")).not.toBeNull();
  });

  it("takes the newest role for a user re-resolved after a change", () => {
    setCachedMembership("t1", "u1", member);
    setCachedMembership("t1", "u1", { ...member, role: "SUPERUSER" });
    expect(getCachedMembership("t1", "u1")?.role).toBe("SUPERUSER");
  });

  it("stays bounded on an instance that serves many users", () => {
    for (let i = 0; i < 1_200; i++) {
      setCachedMembership("t1", `u${i}`, { ...member, id: `u${i}` });
    }
    expect(membershipCacheSize()).toBeLessThanOrEqual(1_000);
    // The cap evicts the oldest, so the most recent resolutions survive.
    expect(getCachedMembership("t1", "u1199")).not.toBeNull();
  });

  it("keeps a user in active use across the cap's evictions", () => {
    setCachedMembership("t1", "u1", member);
    for (let i = 0; i < 1_200; i++) {
      setCachedMembership("t1", `filler${i}`, { ...member, id: `filler${i}` });
      // Reading refreshes recency, which is what stops a busy instance from
      // evicting the very user making the requests.
      getCachedMembership("t1", "u1");
    }
    expect(getCachedMembership("t1", "u1")).toEqual(member);
  });
});
