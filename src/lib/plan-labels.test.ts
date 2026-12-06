import { describe, expect, it } from "vitest";
import { assignablePlanLabels, legacyPlanLabels, planColors, planLabels } from "./config";
import { planLabel } from "./billing/plans";

describe("plan labels", () => {
  it("sells Free and the one paid plan", () => {
    expect(Object.keys(planLabels).sort()).toEqual(["CORE_PORTAL_PRO", "FREE"]);
  });

  it("lets a platform admin assign exactly what is sold", () => {
    expect(assignablePlanLabels).toEqual(planLabels);
  });

  it("never offers the retired plans", () => {
    for (const plan of ["ENTERPRISE", "LITE", "DEFAULT", "PRO", "CORE", "CORE_PORTAL", "CORE_PRO"]) {
      expect(assignablePlanLabels[plan], plan).toBeUndefined();
    }
  });

  it("still names a district on a retired plan", () => {
    // Until the remap script has run, a district on DEFAULT reads "Default";
    // a district still subscribed to Core + Pro reads "Core + Pro".
    for (const plan of Object.keys(legacyPlanLabels)) {
      expect(planLabel(plan), plan).toBe(legacyPlanLabels[plan]);
    }
  });

  it("gives every assignable plan a badge colour and a readable label", () => {
    for (const plan of Object.keys(assignablePlanLabels)) {
      expect(planColors[plan], plan).toBeTruthy();
      expect(planLabel(plan), plan).not.toBe(plan);
    }
  });
});
