import { describe, it, expect } from "vitest";
import { NEW_DISTRICT_TOOLS_CONFIG } from "./provision-tenant";
import { FEATURES, planClears, type FeatureSpec } from "@/lib/features";

const SPECS = FEATURES as unknown as Record<string, FeatureSpec>;
const entries = Object.entries(NEW_DISTRICT_TOOLS_CONFIG);

/**
 * What a district has on the day it signs up.
 *
 * The rule is AI, not plan: running a meeting ships on, anything that calls a
 * model waits to be asked for. Asserting the RULE rather than the list, so a
 * capability added to the seed later has to answer for itself — the previous
 * version of this config shipped every minutes tool off, which left a new
 * board unable to take minutes until someone found the Settings panel.
 */
describe("new-district tool defaults", () => {
  it("names only real registry capabilities", () => {
    // A typo here is silent: the row is written, nothing reads it, and the
    // real capability quietly keeps its registry default.
    for (const [key] of entries) expect(SPECS[key], key).toBeDefined();
  });

  it("seeds only capabilities a district can switch", () => {
    // One without a district switch ignores its row, so seeding it would
    // write a value that silently does nothing.
    for (const [key] of entries) expect(SPECS[key].districtToggle, key).toBe(true);
  });

  it("ships every non-AI tool in the seed ON", () => {
    for (const [key, value] of entries) {
      if (SPECS[key].requiresAi) continue;
      expect(value, `${key} spends no provider budget — it should ship on`).toBe("true");
    }
  });

  it("ships AI tools OFF, bar the documented exceptions", () => {
    // The help assistant, plus FREE's trial tools — which must be exactly the
    // registry's `freeOnReleasedMeeting` entries, so the trial cannot grow a
    // tool here without the registry agreeing.
    const trial = Object.entries(SPECS)
      .filter(([, spec]) => spec.freeOnReleasedMeeting)
      .map(([key]) => key);
    expect(trial.sort()).toEqual(
      ["aiMeetingFeedbackEnabled", "aiMinutesReviewEnabled", "showGenerateNarrative"]
    );
    const allowedOn = new Set(["helpAssistantEnabled", ...trial]);
    for (const [key, value] of entries) {
      if (!SPECS[key].requiresAi) continue;
      if (allowedOn.has(key)) continue;
      expect(value, `${key} calls a model — it must not start on`).toBe("false");
    }
  });

  it("keeps every non-AI seeded tool usable on the tier signup creates", () => {
    // Signup only ever makes FREE tenants. A DEFAULT-floor tool seeded "true"
    // resolves enabled there; one seeded on above that floor would render a
    // Pro badge instead, which is a sales pitch and wants to be deliberate.
    for (const [key, value] of entries) {
      if (value !== "true" || SPECS[key].requiresAi) continue;
      expect(planClears("FREE", SPECS[key].minPlan), key).toBe(true);
    }
  });

  it("ships FREE's trial tools on, above FREE's floor", () => {
    // On, but PRO-floored: they work on the district's released meeting only
    // (freeOnReleasedMeeting) and show as Pro everywhere else.
    for (const key of ["aiMeetingFeedbackEnabled", "showGenerateNarrative", "aiMinutesReviewEnabled"]) {
      expect(NEW_DISTRICT_TOOLS_CONFIG[key], key).toBe("true");
      expect(planClears("FREE", SPECS[key].minPlan), key).toBe(false);
      expect(SPECS[key].freeOnReleasedMeeting, key).toBe(true);
    }

    expect(NEW_DISTRICT_TOOLS_CONFIG.helpAssistantEnabled).toBe("true");
    expect(planClears("FREE", SPECS.helpAssistantEnabled.minPlan)).toBe(true);
  });
});
