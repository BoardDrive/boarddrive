import { describe, it, expect } from "vitest";
import { fleetGate, migrateTenantFleetWaiting, type FleetMigrationResult } from "./migrate-fleet";

/**
 * Two production deployments can serve at once. These pin the rule that keeps
 * them from taking turns re-migrating the fleet: an older journal never acts
 * on, or overwrites, a newer one's stamp.
 */
describe("fleetGate", () => {
  it("is current when the stamp is exactly this journal", () => {
    expect(fleetGate("200:abc", 200, "abc")).toBe("current");
  });

  it("migrates when no stamp has been written yet", () => {
    expect(fleetGate(undefined, 200, "abc")).toBe("migrate");
  });

  it("migrates when the stored journal is older", () => {
    expect(fleetGate("100:old", 200, "abc")).toBe("migrate");
  });

  it("leaves a newer deployment's stamp alone", () => {
    expect(fleetGate("300:new", 200, "abc")).toBe("newer-deployed");
  });

  it("migrates when the journal was edited in place (same when, new hash)", () => {
    expect(fleetGate("200:other", 200, "abc")).toBe("migrate");
  });

  it("treats a malformed stamp as unordered and migrates", () => {
    expect(fleetGate("abc", 200, "abc")).toBe("migrate");
  });
});

describe("migrateTenantFleetWaiting", () => {
  const noSleep = async () => {};

  it("returns at once when the run is not blocked", async () => {
    let calls = 0;
    const r = await migrateTenantFleetWaiting(async () => { calls++; return "done"; }, { sleep: noSleep });
    expect(r).toBe("done");
    expect(calls).toBe(1);
  });

  it("asks again while another instance holds the lease", async () => {
    const outcomes: FleetMigrationResult[] = ["in-progress", "in-progress", "current"];
    const r = await migrateTenantFleetWaiting(async () => outcomes.shift()!, { sleep: noSleep });
    expect(r).toBe("current");
    expect(outcomes).toHaveLength(0);
  });

  it("gives up with in-progress once the wait is spent", async () => {
    let calls = 0;
    const r = await migrateTenantFleetWaiting(
      async () => { calls++; return "in-progress"; },
      { sleep: noSleep, maxWaitMs: 30, pollMs: 10 }
    );
    expect(r).toBe("in-progress");
    expect(calls).toBe(4);
  });
});
