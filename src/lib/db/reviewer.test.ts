import { describe, expect, it } from "vitest";
import {
  checkReviewSql,
  jsonSafe,
  MAX_RESULT_BYTES,
  MAX_ROWS,
  MAX_SQL_CHARS,
  needsLoginRepair,
  REVIEWER_ROLE,
  reviewerConnectionUri,
  reviewerPassword,
  shapeResult,
} from "./reviewer";

const KEY = Buffer.alloc(32, 7);

describe("reviewerPassword", () => {
  it("is stable for a key and changes with it", () => {
    expect(reviewerPassword(KEY)).toBe(reviewerPassword(Buffer.alloc(32, 7)));
    expect(reviewerPassword(KEY)).not.toBe(reviewerPassword(Buffer.alloc(32, 8)));
  });

  it("is URL-safe and long enough for Neon's entropy rule", () => {
    const p = reviewerPassword(KEY);
    expect(p).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(p.length).toBeGreaterThanOrEqual(40);
  });

  it("is not the key itself in another encoding", () => {
    const p = reviewerPassword(KEY);
    expect(p).not.toBe(KEY.toString("base64url"));
    expect(p).not.toContain(KEY.toString("base64").slice(0, 10));
  });
});

describe("reviewerConnectionUri", () => {
  it("swaps in the reviewer's credentials and keeps everything else", () => {
    const uri = reviewerConnectionUri(
      "postgresql://owner:secret@localhost:5432/bd_tenant_board?sslmode=disable",
      "pw"
    );
    const url = new URL(uri);
    expect(url.username).toBe(REVIEWER_ROLE);
    expect(url.password).toBe("pw");
    expect(url.host).toBe("localhost:5432");
    expect(url.pathname).toBe("/bd_tenant_board");
    expect(url.searchParams.get("sslmode")).toBe("disable");
    expect(uri).not.toContain("owner");
    expect(uri).not.toContain("secret");
  });

  it("routes Neon hosts through the pooler", () => {
    const uri = reviewerConnectionUri(
      "postgresql://neondb_owner:x@ep-red-fog-123.us-east-2.aws.neon.tech/neondb?sslmode=require",
      "pw"
    );
    expect(new URL(uri).hostname).toBe("ep-red-fog-123-pooler.us-east-2.aws.neon.tech");
  });
});

describe("checkReviewSql", () => {
  it("accepts a statement and trims it", () => {
    expect(checkReviewSql("  SELECT 1 \n")).toEqual({ ok: true, sql: "SELECT 1" });
  });

  it("refuses non-strings, empty text and oversize text", () => {
    expect(checkReviewSql(42).ok).toBe(false);
    expect(checkReviewSql(undefined).ok).toBe(false);
    expect(checkReviewSql("   ").ok).toBe(false);
    expect(checkReviewSql("x".repeat(MAX_SQL_CHARS + 1)).ok).toBe(false);
  });
});

describe("jsonSafe", () => {
  it("makes driver values serializable", () => {
    expect(jsonSafe(BigInt(10))).toBe("10");
    expect(jsonSafe(new Date("2026-11-13T00:00:00Z"))).toBe("2026-11-13T00:00:00.000Z");
    expect(jsonSafe(Buffer.from("abc"))).toBe("<bytea 3 bytes>");
    expect(jsonSafe(undefined)).toBeNull();
    expect(jsonSafe({ a: [BigInt(1), null] })).toEqual({ a: ["1", null] });
  });
});

describe("shapeResult", () => {
  it("passes a small result through untouched", () => {
    const r = shapeResult({ command: "SELECT", columns: ["a"], rows: [[1], [2]], rowCount: 2 });
    expect(r).toEqual({
      ok: true,
      command: "SELECT",
      columns: ["a"],
      rows: [[1], [2]],
      rowCount: 2,
      truncated: false,
    });
  });

  it("cuts to MAX_ROWS and keeps the real count", () => {
    const rows = Array.from({ length: MAX_ROWS + 50 }, (_, i) => [i]);
    const r = shapeResult({ command: "SELECT", columns: ["a"], rows, rowCount: rows.length });
    expect(r.rows).toHaveLength(MAX_ROWS);
    expect(r.rowCount).toBe(MAX_ROWS + 50);
    expect(r.truncated).toBe(true);
  });

  it("cuts to MAX_RESULT_BYTES, as many rows as fit", () => {
    const wide = "x".repeat(4000);
    const rows = Array.from({ length: 100 }, () => [wide]);
    const r = shapeResult({ command: "SELECT", columns: ["a"], rows, rowCount: 100 });
    const bytes = Buffer.byteLength(JSON.stringify({ columns: r.columns, rows: r.rows }));
    expect(bytes).toBeLessThanOrEqual(MAX_RESULT_BYTES);
    expect(r.truncated).toBe(true);
    // One more row would not have fit.
    const oneMore = Buffer.byteLength(
      JSON.stringify({ columns: r.columns, rows: rows.slice(0, r.rows.length + 1) })
    );
    expect(oneMore).toBeGreaterThan(MAX_RESULT_BYTES);
  });

  it("returns no rows when even one is too big", () => {
    const r = shapeResult({
      command: "SELECT",
      columns: ["a"],
      rows: [["x".repeat(MAX_RESULT_BYTES)]],
      rowCount: 1,
    });
    expect(r.rows).toEqual([]);
    expect(r.truncated).toBe(true);
  });
});

describe("needsLoginRepair", () => {
  it("repairs a NOLOGIN role or a stale password", () => {
    expect(needsLoginRepair({ code: "28P01" })).toBe(true);
    expect(needsLoginRepair({ code: "28000" })).toBe(true);
    expect(needsLoginRepair(new Error('password authentication failed for user "bd_reviewer"'))).toBe(
      true
    );
    expect(needsLoginRepair(new Error('role "bd_reviewer" is not permitted to log in'))).toBe(true);
  });

  it("leaves every other failure alone", () => {
    expect(needsLoginRepair(new Error("connect ECONNREFUSED"))).toBe(false);
    expect(needsLoginRepair({ code: "42501" })).toBe(false);
    expect(needsLoginRepair(null)).toBe(false);
  });
});
