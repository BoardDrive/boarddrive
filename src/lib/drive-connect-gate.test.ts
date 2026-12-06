import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

/**
 * Every route that can connect a district to a Google Shared Drive must ask
 * driveConnectDenial() first.
 *
 * "No Drive of its own" is one of the two rules that define FREE, and it is not
 * a capability — there is no registry entry to enforce it, because FREE clears
 * the CORE floor for everything in the registry by design. It lives in
 * plan-limits.ts and is applied by hand, route by route, which means it can be
 * forgotten route by route too. CLAUDE.md carries the same warning about the
 * driveClaims guard for exactly this reason.
 *
 * Connecting a Drive has two halves and both are here:
 *
 *   - PUT /api/settings              sets driveRootFolderId
 *   - POST .../storage/migrate-to-drive  flips fileWritesTo and copies the files
 *
 * The second was defended only by the first: without a root folder its own
 * validation fails. That is incidental, not enforcement — a district that
 * connected a Drive on Default and moved to Free still has one stored.
 *
 * A source-level assertion rather than a route test on purpose: what needs
 * guarding is that the call is PRESENT in each path, and a third path added
 * without it is the failure this is here to catch.
 */
const DRIVE_CONNECT_ROUTES = [
  "src/app/api/settings/route.ts",
  "src/app/api/admin/storage/migrate-to-drive/route.ts",
];

describe("Drive connect is plan-gated everywhere it can happen", () => {
  it.each(DRIVE_CONNECT_ROUTES)("%s calls driveConnectDenial", (file) => {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    expect(source).toContain("driveConnectDenial");
  });

  it("gates the plan before reading stored Drive settings", () => {
    // Ordering is the whole point on the migrate path: driveRootFolderId
    // survives a downgrade, so a validation-first route would let a Free
    // district through on a value it earned under Default.
    const source = readFileSync(
      join(process.cwd(), "src/app/api/admin/storage/migrate-to-drive/route.ts"),
      "utf8"
    );
    const gate = source.indexOf("driveConnectDenial(plan)");
    const read = source.indexOf("validateDriveForMigrate(tenantId)");
    // Both must be PRESENT. Comparing raw indexOf results would pass on a -1,
    // so deleting the gate entirely would satisfy "the gate comes first".
    expect(gate).toBeGreaterThan(-1);
    expect(read).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(read);
  });
});
