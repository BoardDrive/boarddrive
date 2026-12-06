import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Minutes are read by the public once approved, so nothing written for the
 * board and admins may reach the minutes prompts: not the Private note
 * (`aiSummary`), not the AI board summary (`itemSummary`), and not the board
 * context builder that carries both. This is a source-level guard, on purpose —
 * the failure it prevents is someone reaching for a field that is already on the
 * row they loaded, which no behavioural test of today's prompts would catch.
 */
const root = join(__dirname, "..");
const files = [
  ...readdirSync(join(root, "minutes"))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => join(root, "minutes", f)),
  join(root, "ai", "minutes-shared.ts"),
  join(root, "ai", "minutes-review-shared.ts"),
  join(root, "workflows", "segmented-minutes.ts"),
  join(root, "workflows", "minutes-review.ts"),
];

describe("minutes pipeline stays free of board-facing item fields", () => {
  for (const file of files) {
    it(file.slice(root.length + 1), () => {
      const source = readFileSync(file, "utf8");
      expect(source).not.toMatch(/\baiSummary\b/);
      expect(source).not.toMatch(/\bitemSummary\b/);
      expect(source).not.toMatch(/board-context|redactBoardItem/);
    });
  }
});
