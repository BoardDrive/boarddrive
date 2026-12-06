import { describe, expect, it, vi } from "vitest";

// state.ts opens control and tenant handles for its other exports; the pure
// transition check under test touches neither.
vi.mock("@/lib/db/control", () => ({ getControlDb: () => { throw new Error("no db"); } }));
vi.mock("@/lib/db/tenant-db", () => ({ getTenantDb: async () => { throw new Error("no db"); } }));

const { gainsProAddOn } = await import("./state");

describe("gainsProAddOn", () => {
  it("fires on the move into any plan carrying Pro", () => {
    for (const next of ["PRO", "CORE_PRO", "CORE_PORTAL_PRO"] as const) {
      for (const previous of [undefined, "FREE", "LITE", "DEFAULT", "CORE", "CORE_PORTAL"]) {
        expect(gainsProAddOn(previous, next), `${previous} → ${next}`).toBe(true);
      }
    }
  });

  it("does not re-fire between two plans that both carry Pro", () => {
    // A renewal re-applying the same plan, or adding the Portal to Core + Pro,
    // must not switch back on a tool the district turned off.
    const pro = ["PRO", "CORE_PRO", "CORE_PORTAL_PRO"] as const;
    for (const previous of pro) {
      for (const next of pro) {
        expect(gainsProAddOn(previous, next), `${previous} → ${next}`).toBe(false);
      }
    }
  });

  it("does not fire for plans without Pro", () => {
    for (const next of ["FREE", "LITE", "DEFAULT", "CORE", "CORE_PORTAL"] as const) {
      expect(gainsProAddOn("FREE", next), next).toBe(false);
    }
  });
});
