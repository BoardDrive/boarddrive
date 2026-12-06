import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  reads: [] as Array<{ schemaHash: string | null; lastMigrationError: string | null; connectionStringEncrypted: string | null }>,
  updates: [] as Array<Record<string, unknown>>,
  migrate: vi.fn(),
}));

vi.mock("./control", () => ({
  getControlDb: () => ({
    query: {
      tenants: { findFirst: vi.fn(async () => state.reads.shift()) },
      platformSettings: { findFirst: vi.fn() },
    },
    update: () => ({
      set: (v: Record<string, unknown>) => {
        state.updates.push(v);
        return { where: () => Object.assign(Promise.resolve(), { catch: () => Promise.resolve() }) };
      },
    }),
  }),
}));
vi.mock("./tenant-db", () => ({ getTenantConnectionUri: () => "postgres://direct" }));
vi.mock("./provision-tenant", () => ({
  migrateTenantDatabase: (...a: unknown[]) => state.migrate(...a),
  tenantJournalHash: () => "H",
  tenantJournalLatestWhen: () => 1,
}));
vi.mock("./fleet-lease", () => ({ controlLeaseStore: () => ({}), withFleetLease: vi.fn() }));

import { migrateOneTenant, isTransientMigrationError, retryTransient } from "./migrate-fleet";

const row = (schemaHash: string | null) => ({
  schemaHash,
  lastMigrationError: null,
  connectionStringEncrypted: "enc",
});

beforeEach(() => {
  state.reads = [];
  state.updates = [];
  state.migrate.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("migrateOneTenant error recording", () => {
  it("does not record an error when another runner finished the tenant meanwhile", async () => {
    // First read: stale. After the failure the re-read shows the current hash.
    state.reads = [row("OLD"), row("H")];
    state.migrate.mockRejectedValue(new Error('relation "x" already exists'));
    expect(await migrateOneTenant("t1", "acme", "H")).toBe(true);
    expect(state.updates).toEqual([]);
  });

  it("records the error once for a real failure", async () => {
    state.reads = [row("OLD"), row("OLD")];
    state.migrate.mockRejectedValue(new Error('syntax error at or near "BAD"'));
    expect(await migrateOneTenant("t1", "acme", "H")).toBe(false);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].lastMigrationError).toContain("syntax error");
    expect(state.migrate).toHaveBeenCalledTimes(1);
  });
});

describe("transient retry", () => {
  it("classifies connection errors as transient and SQL errors as not", () => {
    expect(isTransientMigrationError(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }))).toBe(true);
    expect(isTransientMigrationError(new Error("Connection terminated unexpectedly"))).toBe(true);
    expect(isTransientMigrationError(new Error("x", { cause: { code: "57P01" } }))).toBe(true);
    expect(isTransientMigrationError(new Error('relation "x" already exists'))).toBe(false);
    expect(isTransientMigrationError(new Error("syntax error"))).toBe(false);
  });

  it("shares control.ts's message shapes, including the Neon HTTP one", () => {
    expect(isTransientMigrationError(new Error("Error connecting to database: TypeError: fetch failed"))).toBe(true);
    expect(isTransientMigrationError(new Error("x", { cause: new Error("socket hang up") }))).toBe(true);
  });

  it("does not retry a lock timeout, which would only double the wait", () => {
    expect(
      isTransientMigrationError(new Error("timed out after 60000ms waiting for another migration run to finish"))
    ).toBe(false);
  });

  it("retries once on a transient error and then succeeds", async () => {
    const fn = vi.fn().mockRejectedValueOnce(new Error("read ECONNRESET")).mockResolvedValueOnce("ok");
    await expect(retryTransient(fn, "acme", 0)).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("does not retry a non-transient error", async () => {
    const fn = vi.fn().mockRejectedValue(new Error('relation "x" already exists'));
    await expect(retryTransient(fn, "acme", 0)).rejects.toThrow("already exists");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
