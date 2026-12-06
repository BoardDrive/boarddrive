import { describe, it, expect } from "vitest";
import { withFleetLease, type LeaseStore } from "./fleet-lease";

/** In-memory store with the same rules as the SQL: free or lapsed → takeable. */
function memoryStore(clock: { now: number }) {
  let held: { owner: string; expiresAt: number } | null = null;
  const store: LeaseStore = {
    async tryAcquire(owner, ttlMs, takeover = false) {
      if (!takeover && held && held.expiresAt > clock.now) return false;
      held = { owner, expiresAt: clock.now + ttlMs };
      return true;
    },
    async release(owner) {
      if (held?.owner === owner) held = null;
    },
  };
  return { store, holder: () => held?.owner ?? null };
}

describe("withFleetLease", () => {
  it("runs the work and releases the lease", async () => {
    const { store, holder } = memoryStore({ now: 0 });
    const r = await withFleetLease(store, "a", async () => {
      expect(holder()).toBe("a");
      return "done";
    });
    expect(r).toEqual({ acquired: true, value: "done" });
    expect(holder()).toBeNull();
  });

  it("stands down while someone else holds a live lease", async () => {
    const clock = { now: 0 };
    const { store } = memoryStore(clock);
    await store.tryAcquire("a", 1000);
    let ran = false;
    const r = await withFleetLease(store, "b", async () => { ran = true; });
    expect(r).toEqual({ acquired: false });
    expect(ran).toBe(false);
  });

  it("takes over a lease that has lapsed", async () => {
    const clock = { now: 0 };
    const { store, holder } = memoryStore(clock);
    await store.tryAcquire("a", 1000);
    clock.now = 1001;
    const r = await withFleetLease(store, "b", async () => holder());
    expect(r).toEqual({ acquired: true, value: "b" });
  });

  it("takes over a live lease when asked, and the old holder cannot release it", async () => {
    const clock = { now: 0 };
    const { store, holder } = memoryStore(clock);
    await store.tryAcquire("a", 1000);
    const r = await withFleetLease(store, "b", async () => {
      await store.release("a");
      return holder();
    }, 1000, true);
    expect(r).toEqual({ acquired: true, value: "b" });
    expect(holder()).toBeNull();
  });

  it("releases when the work throws, and does not release someone else's lease", async () => {
    const { store, holder } = memoryStore({ now: 0 });
    await expect(withFleetLease(store, "a", async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(holder()).toBeNull();
    await store.tryAcquire("c", 1000);
    await store.release("a");
    expect(holder()).toBe("c");
  });
});
