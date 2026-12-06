import { describe, it, expect, vi } from "vitest";
import { installTransientRetry } from "./control";

/**
 * The retry wrapper replays a statement after the connection drops. The rule
 * that keeps that safe is that it only ever replays reads: a write that
 * committed before the response was lost would be applied twice. These tests
 * pin that rule, since nothing else in the system would notice if it eroded.
 */

const RESET = () => Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });

/** A fake pool whose query() fails `failures` times before succeeding. */
function fakePool(failures: number, error: () => Error = RESET) {
  const query = vi.fn(async () => {
    if (query.mock.calls.length <= failures) throw error();
    return { rows: [] };
  });
  const pool = { query: query as (...args: unknown[]) => Promise<unknown> };
  installTransientRetry(pool);
  return { pool, calls: () => query.mock.calls.length };
}

describe("installTransientRetry", () => {
  it("retries a SELECT once after a dropped connection", async () => {
    const { pool, calls } = fakePool(1);
    await expect(pool.query("SELECT 1")).resolves.toEqual({ rows: [] });
    expect(calls()).toBe(2);
  });

  it("does NOT retry a write — replaying it could double-apply", async () => {
    const { pool, calls } = fakePool(1);
    await expect(pool.query("INSERT INTO meetings (id) VALUES ($1)")).rejects.toThrow("ECONNRESET");
    expect(calls()).toBe(1);
  });

  it("does not retry UPDATE or DELETE either", async () => {
    for (const sql of ["UPDATE meetings SET title = $1", "DELETE FROM meetings WHERE id = $1"]) {
      const { pool, calls } = fakePool(1);
      await expect(pool.query(sql)).rejects.toThrow("ECONNRESET");
      expect(calls()).toBe(1);
    }
  });

  it("does not retry a genuine query error on a SELECT", async () => {
    const { pool, calls } = fakePool(1, () => new Error('column "nope" does not exist'));
    await expect(pool.query("SELECT nope FROM meetings")).rejects.toThrow("does not exist");
    expect(calls()).toBe(1);
  });

  it("gives up after a single retry rather than looping", async () => {
    const { pool, calls } = fakePool(2);
    await expect(pool.query("SELECT 1")).rejects.toThrow("ECONNRESET");
    expect(calls()).toBe(2);
  });

  // The first pass at this matched only "Connection terminated unexpectedly".
  // What a suspended Neon compute actually produces is a connectionTimeoutMillis
  // expiry, whose message is close enough to read past and different enough not
  // to match — so every occurrence in production fell straight through.
  it("retries the connect-timeout production actually logged", async () => {
    const { pool, calls } = fakePool(
      1,
      () => new Error("Connection terminated due to connection timeout")
    );
    await expect(pool.query("SELECT 1")).resolves.toEqual({ rows: [] });
    expect(calls()).toBe(2);
  });

  it("recognises the other connection-drop shapes seen in production", async () => {
    const messages = [
      "Connection terminated unexpectedly",
      "timeout exceeded when trying to connect",
      "terminating connection due to administrator command",
      "socket hang up",
      "connect ETIMEDOUT 10.0.0.1:5432",
      // Neon's HTTP path (poolQueryViaFetch), verbatim from production.
      "Error connecting to database: TypeError: fetch failed",
    ];
    for (const message of messages) {
      const { pool, calls } = fakePool(1, () => new Error(message));
      await expect(pool.query("SELECT 1")).resolves.toEqual({ rows: [] });
      expect(calls()).toBe(2);
    }
  });

  it("accepts the { text } query form drizzle uses", async () => {
    const { pool, calls } = fakePool(1);
    await expect(pool.query({ text: "SELECT 1", values: [] })).resolves.toEqual({ rows: [] });
    expect(calls()).toBe(2);
  });

  it("tolerates leading whitespace and newlines before SELECT", async () => {
    const { pool, calls } = fakePool(1);
    await expect(pool.query("\n  select id from meetings")).resolves.toEqual({ rows: [] });
    expect(calls()).toBe(2);
  });
});
