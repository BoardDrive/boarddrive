import { describe, expect, it, vi } from "vitest";

vi.mock("./db-tools", () => ({
  listDistrictsTool: async () => ({ districts: [] }),
  runSqlTool: async () => {
    throw new Error("boom");
  },
  topQueriesTool: async (a: unknown) => ({ called: "top_queries", a }),
  rowCountTool: async (a: unknown) => ({ called: "row_count", a }),
}));

const { REVIEW_TOOL_DEFINITIONS, REVIEW_TOOL_NAMES, runReviewTool } = await import("./tools");

describe("review tool registry", () => {
  it("has unique names and a JSON-schema object for every tool", () => {
    expect(new Set(REVIEW_TOOL_NAMES).size).toBe(REVIEW_TOOL_NAMES.length);
    for (const def of REVIEW_TOOL_DEFINITIONS) {
      expect(def.type).toBe("function");
      expect(def.function.parameters).toMatchObject({ type: "object" });
      expect(def.function.description.length).toBeGreaterThan(20);
    }
  });

  it("offers reads only", () => {
    // A tool that writes needs a decision, not an entry here.
    for (const name of REVIEW_TOOL_NAMES) {
      expect(name).not.toMatch(/write|update|delete|create|insert|drop|alter|set_|apply|migrate/);
    }
  });

  it("passes parsed arguments to the handler", async () => {
    expect(await runReviewTool("row_count", '{"district":"lhs","table":"meetings"}')).toEqual({
      called: "row_count",
      a: { district: "lhs", table: "meetings" },
    });
  });

  it("answers every failure as a value", async () => {
    expect(await runReviewTool("drop_everything", "{}")).toHaveProperty("error");
    expect(await runReviewTool("row_count", "{not json")).toHaveProperty("error");
    expect(await runReviewTool("row_count", "[1,2]")).toHaveProperty("error");
    expect(await runReviewTool("run_sql", '{"district":"x","sql":"select 1"}')).toEqual({ error: "boom" });
  });

  it("treats empty arguments as an empty object", async () => {
    expect(await runReviewTool("list_districts", "")).toEqual({ districts: [] });
  });
});
