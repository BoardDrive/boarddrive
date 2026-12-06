import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("cold-start timing log", () => {
  let logs: string[];
  beforeEach(() => {
    vi.resetModules();
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("boarddrive.coldStartMarks")];
    vi.stubEnv("VITEST", "");
    logs = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      logs.push(String(line));
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("logs each mark once per process, with both clocks", async () => {
    const { coldMark } = await import("./cold-start");
    coldMark("register:start");
    coldMark("register:start");
    coldMark("app:first-code", { via: "auth" });
    expect(logs).toHaveLength(2);
    const first = JSON.parse(logs[0]);
    expect(first).toMatchObject({ event: "cold-start", mark: "register:start" });
    expect(typeof first.at).toBe("number");
    expect(typeof first.cpuMs).toBe("number");
    expect(JSON.parse(logs[1])).toMatchObject({ mark: "app:first-code", via: "auth" });
  });

  it("times only the first two queries on a pool, and passes results and errors through", async () => {
    const { timeFirstQueries } = await import("./cold-start");
    let n = 0;
    const pool = {
      query: async (..._args: unknown[]) => {
        n++;
        if (n === 2) throw new Error("boom");
        return { rows: [n] };
      },
    };
    timeFirstQueries(pool, "control");
    await expect(pool.query("select 1")).resolves.toEqual({ rows: [1] });
    await expect(pool.query("select 2")).rejects.toThrow("boom");
    await expect(pool.query("select 3")).resolves.toEqual({ rows: [3] });
    const marks = logs.map((l) => JSON.parse(l));
    expect(marks.map((m) => m.mark)).toEqual(["db:control:first-query", "db:control:second-query"]);
    expect(marks[0].ok).toBe(true);
    expect(marks[1].ok).toBe(false);
    expect(typeof marks[0].ms).toBe("number");
    // No query text or parameters reach the log.
    expect(logs.join("")).not.toContain("select");
  });

  it("is silent under the test runner and when switched off", async () => {
    vi.stubEnv("VITEST", "true");
    const { coldMark } = await import("./cold-start");
    coldMark("register:start");
    vi.stubEnv("VITEST", "");
    vi.stubEnv("COLD_START_LOG", "0");
    coldMark("app:first-code");
    expect(logs).toHaveLength(0);
  });
});
