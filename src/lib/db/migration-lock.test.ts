import { describe, it, expect, vi } from "vitest";
import { withMigrationLock, type LockClient } from "./migration-lock";

/** A fake session whose pg_try_advisory_lock answers from a script. */
function fakeClient(answers: boolean[]) {
  const calls: string[] = [];
  const client: LockClient = {
    query: vi.fn(async (sql: string) => {
      calls.push(sql);
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: answers.shift() ?? true }] };
      return { rows: [{}] };
    }),
  };
  return { client, calls };
}

describe("withMigrationLock", () => {
  it("runs the work under the lock and unlocks afterwards", async () => {
    const { client, calls } = fakeClient([true]);
    const result = await withMigrationLock(client, async () => {
      expect(calls).toHaveLength(1);
      return 42;
    });
    expect(result).toBe(42);
    expect(calls[1]).toContain("pg_advisory_unlock");
  });

  it("waits while another runner holds the lock, then proceeds", async () => {
    const { client } = fakeClient([false, false, true]);
    const sleep = vi.fn(async () => {});
    await withMigrationLock(client, async () => "ok", { sleep });
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("gives up after the timeout without running the work", async () => {
    const { client } = fakeClient([false, false, false, false, false]);
    let t = 0;
    const fn = vi.fn(async () => "never");
    await expect(
      withMigrationLock(client, fn, { timeoutMs: 1000, pollMs: 400, sleep: async () => { t += 400; }, now: () => t })
    ).rejects.toThrow(/timed out/);
    expect(fn).not.toHaveBeenCalled();
  });

  it("unlocks even when the work throws", async () => {
    const { client, calls } = fakeClient([true]);
    await expect(withMigrationLock(client, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(calls.at(-1)).toContain("pg_advisory_unlock");
  });
});
