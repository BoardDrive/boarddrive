import { describe, expect, it } from "vitest";
import {
  BETA_FEATURE_NAMES,
  betaGranted,
  FEATURES,
  isFeatureWritable,
  planClears,
  planMaySwitch,
  type FeatureSpec,
} from "./features";

/**
 * `FEATURES` is a frozen literal, so `Object.entries` widens to a union of ~30
 * distinct shapes and the optional fields (`denied`, `lockedMessage`) are only
 * present on the members that set them. Read through the declared interface
 * instead, which is what the resolver sees.
 */
const SPECS = Object.entries(FEATURES) as [string, FeatureSpec][];
import { TENANT_WRITABLE_SETTING_KEYS } from "./settings";
import { planLabels } from "./config";
import { planEnum } from "./db/control-schema";

/**
 * The plan floor.
 *
 * One rule to check: **Pro buys AI and nothing else.** Every non-AI capability
 * sits on the CORE floor, which every plan clears, so the interesting
 * assertions are the two halves of that biconditional and the fail-closed
 * behaviour for a plan this build has never heard of.
 */

describe("the plans the product sells", () => {
  it("are all real values of the pg enum", () => {
    // Both tenant routes derive VALID_PLANS from `planLabels`, so a label with
    // no matching enum value is a plan a platform admin can pick and the
    // INSERT then rejects.
    for (const plan of Object.keys(planLabels)) {
      expect(planEnum.enumValues, plan).toContain(plan);
    }
  });

  it("do not include ENTERPRISE, which is retired but still in the enum", () => {
    // The enum keeps every plan the product has ever had; `planLabels` is what
    // it sells today. ENTERPRISE is only reachable by a row that predates its
    // retirement — which matters more than it reads, because ENTERPRISE clears
    // the Pro floor, so anything that lets it be SET hands out AI.
    expect(planEnum.enumValues).toContain("ENTERPRISE");
    expect(planLabels).not.toHaveProperty("ENTERPRISE");
  });
});

const BUNDLES = ["CORE", "CORE_PORTAL", "CORE_PRO", "CORE_PORTAL_PRO"] as const;
const LEGACY = ["LITE", "DEFAULT", "PRO"] as const;

describe("planClears", () => {
  it("lets every plan through the CORE floor", () => {
    // FREE included, and that is the whole design of the tier: it is a Core
    // district with quantity limits (see plan-limits.ts), not a district
    // missing capabilities.
    for (const plan of ["FREE", ...BUNDLES, ...LEGACY]) {
      expect(planClears(plan, "CORE"), plan).toBe(true);
    }
  });

  it("gives each add-on only to the bundles that carry it", () => {
    // The add-ons are independent: Pro without the Portal is a real bundle.
    const expected: Record<string, { PORTAL: boolean; PRO: boolean }> = {
      FREE: { PORTAL: false, PRO: false },
      CORE: { PORTAL: false, PRO: false },
      CORE_PORTAL: { PORTAL: true, PRO: false },
      CORE_PRO: { PORTAL: false, PRO: true },
      CORE_PORTAL_PRO: { PORTAL: true, PRO: true },
    };
    for (const [plan, floors] of Object.entries(expected)) {
      expect(planClears(plan, "PORTAL"), `${plan} PORTAL`).toBe(floors.PORTAL);
      expect(planClears(plan, "PRO"), `${plan} PRO`).toBe(floors.PRO);
    }
  });

  it("clears the old ladder as its bundle equivalent", () => {
    // Until billing moves to add-ons, a district on LITE / DEFAULT / PRO must
    // keep exactly what it had: LITE ≈ CORE, DEFAULT ≈ CORE_PORTAL (it had a
    // public archive), PRO ≈ CORE_PORTAL_PRO.
    const equivalent = { LITE: "CORE", DEFAULT: "CORE_PORTAL", PRO: "CORE_PORTAL_PRO" };
    for (const [legacy, bundle] of Object.entries(equivalent)) {
      for (const floor of ["CORE", "PORTAL", "PRO"] as const) {
        expect(planClears(legacy, floor), `${legacy} ${floor}`).toBe(planClears(bundle, floor));
      }
    }
  });

  it("keeps the unpaid plans out of Pro capabilities", () => {
    expect(planClears("FREE", "PRO")).toBe(false);
    expect(planClears("LITE", "PRO")).toBe(false);
    expect(planClears("DEFAULT", "PRO")).toBe(false);
    expect(planClears("PRO", "PRO")).toBe(true);
  });

  it("does not let the retired ENTERPRISE plan clear the Pro floor", () => {
    // ENTERPRISE briefly did, on the reasoning that the most expensive plan
    // cannot be the one without AI. But it is not sold, cannot be created, and
    // cannot be set — an orphan holding the largest capability grant in the
    // system. No tenant row holds it; one that did would read as CORE,
    // which is what these assertions describe.
    expect(planClears("ENTERPRISE", "PRO")).toBe(false);
    expect(planClears("ENTERPRISE", "PORTAL")).toBe(false);
    expect(planClears("ENTERPRISE", "CORE")).toBe(true);
  });

  it("reads an absent or unrecognised plan as CORE", () => {
    // The control DB is shared across deploys, so `tenants.plan` can hold a
    // value this build has never heard of. It must keep every base capability
    // and unlock no add-on.
    for (const plan of [undefined, null, "", "NONSENSE"]) {
      expect(planClears(plan, "CORE")).toBe(true);
      expect(planClears(plan, "PORTAL")).toBe(false);
      expect(planClears(plan, "PRO")).toBe(false);
    }
  });
});

describe("the registry", () => {
  it("puts every AI capability on PRO — except the two documented exceptions", () => {
    // helpAssistantEnabled never sees district data; the file description and
    // rename pair (one model call) does, and is on every plan by product
    // decision (see their entries). Adding another name here is a pricing
    // decision, not a test fix.
    const onCore = new Set(["helpAssistantEnabled", "aiFileDescriptionEnabled", "aiFileRenameEnabled"]);
    for (const [name, spec] of Object.entries(FEATURES)) {
      if (!spec.requiresAi) continue;
      const expected = onCore.has(name) ? "CORE" : "PRO";
      expect(spec.minPlan, name).toBe(expected);
    }
  });

  it("keeps file description and renaming on for every plan, Free included, and on by default", () => {
    for (const spec of [FEATURES.aiFileDescriptionEnabled, FEATURES.aiFileRenameEnabled]) {
      expect(spec.default).toBe(true);
      for (const plan of ["FREE", ...BUNDLES, ...LEGACY]) {
        expect(planClears(plan, spec.minPlan), plan).toBe(true);
      }
    }
    // The summary did not move with it.
    expect(FEATURES.aiAttachmentSummaryEnabled.minPlan).toBe("PRO");
  });

  it("offers FREE's trial only on Pro capabilities, and only the three named", () => {
    // freeOnReleasedMeeting lifts a PRO floor on one meeting; anywhere else it
    // would mean nothing, and a fourth entry is a pricing decision.
    const trial = SPECS.filter(([, spec]) => spec.freeOnReleasedMeeting).map(([name]) => name);
    expect(trial.sort()).toEqual(["aiMeetingFeedbackEnabled", "aiMinutesReviewEnabled", "showGenerateNarrative"]);
    for (const name of trial) expect(FEATURES[name as keyof typeof FEATURES].minPlan, name).toBe("PRO");
  });

  it("puts nothing on PRO that does not spend provider budget", () => {
    // The other half of the biconditional, and the half that actually enforces
    // the pricing model: a capability that never calls a model must not be an
    // upsell. If you are adding a Pro-floored entry and this fails, the entry
    // is the thing to change, not this test.
    for (const [name, spec] of Object.entries(FEATURES)) {
      if (spec.minPlan === "PRO") expect(spec.requiresAi, name).toBe(true);
    }
  });

  it("keeps the capabilities that used to carry the Pro tier on CORE", () => {
    // Named explicitly rather than derived: these are the non-AI capabilities
    // the pricing change moved that are still district toggles (the rest are
    // no longer toggles at all), and a silent revert of either is the
    // regression worth catching.
    for (const name of ["showMotionTracking", "magicLinkInvitesEnabled"] as const) {
      expect(FEATURES[name].minPlan, name).toBe("CORE");
    }
  });

  it("keeps upgrade copy out of the feature-off message", () => {
    // `denied` answers "your district switched this off", `lockedMessage`
    // answers "your plan does not include this". Selling an upgrade to a
    // district that is already on the right plan and simply toggled the tool
    // off is the bug this guards — it made the minutes editor look paywalled.
    for (const [name, spec] of SPECS) {
      expect(spec.denied ?? "", name).not.toMatch(/requires a|upgrade|higher plan/i);
    }
  });

  it("only puts a lockedMessage where a plan can actually lock", () => {
    // Every plan clears a CORE floor, so a lockedMessage on one is copy
    // that can never be served — a sign the two fields got swapped.
    for (const [name, spec] of SPECS) {
      if (spec.lockedMessage) expect(spec.minPlan, name).toBe("PRO");
    }
  });

  it("gives every plan file uploads", () => {
    // FREE attaches files like anyone else — what it does not get is a Google
    // Shared Drive of its own, which is not a registry capability at all. See
    // driveConnectDenial in plan-limits.ts.
    for (const plan of ["FREE", "LITE", "CORE"]) {
      expect(planClears(plan, FEATURES.driveUploadsEnabled.minPlan), plan).toBe(true);
    }
  });
});


describe("isFeatureWritable", () => {
  it("refuses a Pro-only key to a district without the Pro add-on", () => {
    expect(isFeatureWritable("aiPodcastEnabled", "DEFAULT")).toBe(false);
    expect(isFeatureWritable("aiPodcastEnabled", "CORE_PORTAL")).toBe(false);
    expect(isFeatureWritable("aiPodcastEnabled", "PRO")).toBe(true);
    expect(isFeatureWritable("aiPodcastEnabled", "CORE_PRO")).toBe(true);
  });

  it("lets LITE and FREE write every non-AI key", () => {
    for (const plan of ["LITE", "FREE"]) {
      expect(isFeatureWritable("driveUploadsEnabled", plan), plan).toBe(true);
      expect(isFeatureWritable("showMotionTracking", plan), plan).toBe(true);
      expect(isFeatureWritable("aiPodcastEnabled", plan), plan).toBe(false);
    }
  });

  it("lets FREE switch its trial tools, and only those, among Pro keys", () => {
    for (const key of ["showGenerateNarrative", "aiMeetingFeedbackEnabled", "aiMinutesReviewEnabled"] as const) {
      expect(isFeatureWritable(key, "FREE"), key).toBe(true);
      expect(planMaySwitch(key, "FREE"), key).toBe(true);
      // Core without Pro gets no trial: it is not FREE.
      expect(planMaySwitch(key, "CORE"), key).toBe(false);
    }
    expect(isFeatureWritable("aiPodcastEnabled", "FREE")).toBe(false);
  });

  it("leaves keys that are not capabilities alone", () => {
    expect(isFeatureWritable("districtName", "LITE")).toBe(true);
  });
});

describe("every capability is writable through /api/settings", () => {
  /**
   * The Settings page saves all of its fields in ONE batch, and the PUT handler
   * rejects the whole batch when any key falls outside
   * TENANT_WRITABLE_SETTING_KEYS. So a registry key missing from that allowlist
   * does not quietly fail its own toggle — it 400s every save on the page, and
   * the district cannot change its name, meeting defaults, or Drive folder
   * either. `aiConsentActionEnabled` shipped missing and did exactly that: the
   * page rendered its toggle, sent it on every save, and nothing on that page
   * could be saved until it was added.
   *
   * The UI derives its toggles from FEATURES, so the two lists have to agree by
   * construction. This test is the thing that says so.
   */
  it("lists no registry key the settings route would reject", () => {
    const missing = SPECS.filter(
      ([key, spec]) => spec.districtToggle && !TENANT_WRITABLE_SETTING_KEYS.has(key)
    ).map(([key]) => key);
    expect(missing).toEqual([]);
  });
});

describe("capabilities without a district switch", () => {
  const fixed = SPECS.filter(([, spec]) => !spec.districtToggle);

  it("are not writable, so a stale settings row cannot be re-created", () => {
    for (const [key] of fixed) {
      expect(TENANT_WRITABLE_SETTING_KEYS.has(key), key).toBe(false);
      expect(isFeatureWritable(key, "PRO"), key).toBe(false);
    }
  });

  it("default on, since the default is the only value they can take", () => {
    // One defaulting off would be a capability nobody could ever turn on.
    for (const [key, spec] of fixed) expect(spec.default, key).toBe(true);
  });
});

describe("capabilities the meeting editor renders from", () => {
  /**
   * The LITE pivot briefly tied the per-item READY/DRAFT control to
   * `showMoveToReview`, which is seeded false for every new district — so the
   * flags disappeared for DEFAULT and PRO districts that had simply never
   * turned the REVIEW step on. These pin the floors the editor depends on, so
   * the next round of tier-paring has to notice what it is taking away.
   */
  it("keeps the REVIEW-step toggle a district choice, not a plan floor", () => {
    // Whatever a district does with this, it must never be the thing that
    // decides whether unrelated editor controls render.
    expect(FEATURES.showMoveToReview.minPlan).toBe("CORE");
  });
});

describe("beta capabilities", () => {
  it("each declare `beta` explicitly", () => {
    // Rule 1 at the top of features.ts: no defaulted fields. A missing `beta`
    // reads as undefined, i.e. not a beta, i.e. every district has it.
    for (const [key, spec] of SPECS) expect(typeof spec.beta, key).toBe("boolean");
  });

  it("each have a district switch for the grant to sit above", () => {
    // Without one, a grant would turn the beta on for the district outright,
    // which is not what granting means (see FeatureSpec.beta).
    for (const key of BETA_FEATURE_NAMES) {
      expect(FEATURES[key].districtToggle, key).toBe(true);
      expect(TENANT_WRITABLE_SETTING_KEYS.has(key), key).toBe(true);
    }
  });

  it("are granted only by an array that names them", () => {
    const [beta] = BETA_FEATURE_NAMES;
    expect(betaGranted(beta, [beta])).toBe(true);
    for (const junk of [[], null, undefined, beta, { [beta]: true }, [beta.toUpperCase()]]) {
      expect(betaGranted(beta, junk), JSON.stringify(junk)).toBe(false);
    }
  });

  it("never gate a non-beta", () => {
    const nonBeta = SPECS.find(([, spec]) => !spec.beta)![0] as keyof typeof FEATURES;
    expect(betaGranted(nonBeta, null)).toBe(true);
  });
});

describe("capability requirements", () => {
  it("name a real capability that has no requirement of its own", () => {
    // One level deep is what lets the resolver fold them in a single pass.
    for (const [key, spec] of SPECS) {
      if (!spec.requires) continue;
      const needed = (FEATURES as unknown as Record<string, FeatureSpec>)[spec.requires];
      expect(needed, `${key} requires ${spec.requires}`).toBeDefined();
      expect(needed.requires, `${key} requires ${spec.requires}`).toBeNull();
    }
  });

  it("tie the summary page and PDF to the Summary Maker", () => {
    expect(FEATURES.showSummary.requires).toBe("aiItemSummaryEnabled");
  });
});
