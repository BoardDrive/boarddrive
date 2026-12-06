import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * How many queries the capability registry costs to resolve.
 *
 * `resolveFeatureStates` answers all ~30 registry keys at once, and it is on
 * the critical path of nearly every page in the app: /api/config/public calls
 * it, the agenda editor's edit-data route calls it, the item editor and every
 * admin settings page call it. It used to map over FEATURE_NAMES calling the
 * SINGLE-key reader — and `getTenantSetting` is a one-key wrapper around
 * `getTenantSettings([key])`, so each name issued its own SELECT against a
 * table with a handful of rows. Launching them inside one `Promise.all` did
 * not make them one query; it made them thirty concurrent ones.
 *
 * The failure mode of a regression here is invisible: every value still
 * resolves correctly, the page just quietly costs thirty round trips again.
 * Hence the query COUNT is the assertion, alongside the value mapping and the
 * fail-soft behaviour that has to survive the batching.
 */

const reads: string[][] = [];
let settingsValue: Record<string, string | null> | Error = {};

// No gateway credential lookup here: these tests are about the district's
// switches. src/lib/ai-credentials.test.ts covers "no credential → AI off".
vi.mock("@/lib/ai-credentials", () => ({
  aiCredentialsAvailable: async () => true,
}));

vi.mock("@/lib/settings", () => ({
  getTenantSettings: vi.fn(async (keys: string[]) => {
    reads.push(keys);
    const rows = settingsValue;
    if (rows instanceof Error) throw rows;
    return Object.fromEntries(keys.map((k) => [k, rows[k] ?? null]));
  }),
  getTenantSetting: vi.fn(async (key: string) => {
    reads.push([key]);
    const rows = settingsValue;
    if (rows instanceof Error) throw rows;
    return rows[key] ?? null;
  }),
}));

let betaGrants: unknown | Error = [];
const registryReads: string[] = [];

vi.mock("@/lib/tenant", () => ({
  getTenantContext: vi.fn(async () => ({ id: "t1", plan: "PRO" })),
  // requireFeature's refusal carries the billing link, which is slug-prefixed.
  getTenantSlug: vi.fn(async () => "t1"),
  getTenantById: vi.fn(async (id: string) => {
    registryReads.push(id);
    if (betaGrants instanceof Error) throw betaGrants;
    return { id, betaFeatures: betaGrants };
  }),
}));

const { resolveFeatureStates, requireFeature } = await import("./features-server");
const { FEATURE_NAMES, BETA_FEATURE_NAMES, getFeatureSpec } = await import("./features");
const { AI_ENABLED_KEY } = await import("./ai-settings");

const CTX = { tenantId: "t1", plan: "PRO" as const };

beforeEach(() => {
  reads.length = 0;
  registryReads.length = 0;
  settingsValue = {};
  betaGrants = [];
});

describe("resolveFeatureStates query cost", () => {
  it("reads every capability in ONE settings call, not one per capability", async () => {
    await resolveFeatureStates(CTX);

    expect(reads).toHaveLength(1);
    // And that single call must actually ask for everything, or the missing
    // keys just fall back to their defaults and the bug is silent.
    expect(new Set(reads[0])).toEqual(new Set([...FEATURE_NAMES, AI_ENABLED_KEY]));
  });

  it("asks for the master AI switch in the same call, not a second one", async () => {
    // Every `requiresAi` capability consults it, so resolving it separately
    // would be a round trip to answer one boolean. Asserting it rides along
    // with the capability keys, not merely that it was asked for somewhere —
    // the version this replaced also read it, just in a call of its own.
    await resolveFeatureStates(CTX);
    const withFeatures = reads.find((keys) => keys.includes(FEATURE_NAMES[0]));
    expect(withFeatures).toContain(AI_ENABLED_KEY);
  });

  it("costs one call no matter how many capabilities the registry grows to", async () => {
    // Guards the shape of the fix rather than today's count: a per-key loop
    // reintroduced later would scale with FEATURE_NAMES, and this stays at 1.
    expect(FEATURE_NAMES.length).toBeGreaterThan(1);
    await resolveFeatureStates(CTX);
    expect(reads).toHaveLength(1);
  });
});

describe("resolveFeatureStates values", () => {
  it("reads each capability's own toggle out of the batch", async () => {
    // Pick a capability off the CORE floor so PRO cannot lock it, and drive
    // it from both sides to prove the value comes from the row, not a default.
    const name = FEATURE_NAMES.find((n) => !getFeatureSpec(n).requiresAi)!;

    settingsValue = { [name]: "true" };
    expect((await resolveFeatureStates(CTX))[name].visible).toBe(true);

    settingsValue = { [name]: "false" };
    expect((await resolveFeatureStates(CTX))[name].visible).toBe(false);
  });

  it("falls back to the registry default when the district has no row", async () => {
    settingsValue = {};
    const states = await resolveFeatureStates(CTX);
    for (const name of FEATURE_NAMES) {
      const spec = getFeatureSpec(name);
      if (spec.requiresAi) continue; // gated separately, covered below
      // No grants here: an ungranted beta is off whatever its default
      // (covered in "beta capabilities" below).
      expect(states[name].visible, name).toBe(spec.beta ? false : spec.default);
    }
  });

  it("switches every requiresAi capability off when the master AI switch is off", async () => {
    const aiNames = FEATURE_NAMES.filter((n) => getFeatureSpec(n).requiresAi);
    expect(aiNames.length).toBeGreaterThan(0);

    // Toggled ON individually, but the district's master switch is off.
    settingsValue = {
      [AI_ENABLED_KEY]: "false",
      ...Object.fromEntries(aiNames.map((n) => [n, "true"])),
    };
    const states = await resolveFeatureStates(CTX);
    for (const name of aiNames) expect(states[name].visible, name).toBe(false);
  });

  it("treats an absent AI switch as on, matching isAiEnabled", async () => {
    // isAiEnabled's rule is `raw !== "false"` — absent means on. Reading the
    // key out of a batch must not turn that into "absent means off".
    // Not a beta, which would also need a platform grant.
    const name = FEATURE_NAMES.find((n) => getFeatureSpec(n).requiresAi && !getFeatureSpec(n).beta)!;
    settingsValue = { [name]: "true" };
    expect((await resolveFeatureStates(CTX))[name].visible).toBe(true);
  });

  it("locks capabilities above the tenant's plan floor", async () => {
    const locked = FEATURE_NAMES.filter((n) => getFeatureSpec(n).minPlan === "PRO");
    if (locked.length === 0) return; // registry has no Pro floor today
    settingsValue = Object.fromEntries(locked.map((n) => [n, "true"]));
    const states = await resolveFeatureStates({ tenantId: "t1", plan: "DEFAULT" });
    for (const name of locked) {
      expect(states[name].locked, name).toBe(true);
      expect(states[name].enabled, name).toBe(false);
    }
  });
});

describe("resolveFeatureStates when the read fails", () => {
  it("lands exactly where the per-key catches used to: defaults on, AI off", async () => {
    // The old code caught per key (null -> registry default) and separately
    // caught isAiEnabled (-> false). One batched read has one catch, so this
    // is the case most easily lost in the rewrite.
    settingsValue = new Error("neon is having a day");
    const states = await resolveFeatureStates(CTX);

    for (const name of FEATURE_NAMES) {
      const spec = getFeatureSpec(name);
      expect(states[name].visible, name).toBe(spec.requiresAi || spec.beta ? false : spec.default);
    }
  });

  it("resolves everything off when there is no tenant context", async () => {
    const states = await resolveFeatureStates({ tenantId: null, plan: "PRO" });
    for (const name of FEATURE_NAMES) {
      expect(states[name], name).toEqual({ visible: false, locked: false, enabled: false, granted: false });
    }
    // Fails closed without touching the database at all.
    expect(reads).toHaveLength(0);
  });
});

/**
 * The two refusals read differently on purpose.
 *
 * A district below the plan floor is being sold something; a district that
 * switched the tool off is not. Answering the second with upgrade copy made
 * the minutes editor look paywalled when it was not — so the branch a caller
 * lands on, and the prose it carries, are both worth pinning.
 */
describe("requireFeature refusals", () => {
  it("lets an enabled capability through", async () => {
    settingsValue = { showMotionTracking: "true" };
    expect(await requireFeature("showMotionTracking", CTX)).toBeNull();
  });

  it("answers a plan lock with the capability's own upgrade copy", async () => {
    // showGenerateNarrative is PRO-floored, so a DEFAULT district is locked
    // out of it however its toggle is set.
    const res = await requireFeature("showGenerateNarrative", {
      tenantId: "t1",
      plan: "DEFAULT",
    });
    expect(res?.status).toBe(403);
    const body = await res!.json();
    expect(body.code).toBe("plan-locked");
    expect(body.error).toBe(getFeatureSpec("showGenerateNarrative").lockedMessage);
  });

  it("answers a district toggle with `denied`, not upgrade copy", async () => {
    // A plan that clears the floor, so the only thing still refusing is the
    // district's own switch. This used to come back as "requires a Pro plan"
    // to a district already on Pro.
    settingsValue = { showGenerateNarrative: "false" };
    const res = await requireFeature("showGenerateNarrative", CTX);
    expect(res?.status).toBe(403);
    const body = await res!.json();
    expect(body.code).toBe("feature-off");
    expect(body.error).not.toMatch(/\bplan\b/i);
  });

  it("serves the curated `denied` line rather than regenerating one", async () => {
    // helpAssistantEnabled's copy differs from the generated fallback by more
    // than punctuation, so this pins that the registry string is actually
    // reached — a resolver that always composes `${label} is turned off…`
    // passes the test above while quietly retiring 21 hand-written lines.
    const spec = getFeatureSpec("helpAssistantEnabled");
    expect(spec.denied).toBeDefined();
    expect(spec.denied).not.toBe(`${spec.label} is turned off for this district.`);

    settingsValue = { helpAssistantEnabled: "false" };
    const body = await (await requireFeature("helpAssistantEnabled", CTX))!.json();
    expect(body.error).toBe(spec.denied);
  });

  it("falls back to a generic line for a capability with no `denied`", async () => {
    const name = FEATURE_NAMES.find(
      (n) => !getFeatureSpec(n).denied && getFeatureSpec(n).minPlan === "CORE"
    );
    if (!name) return; // every DEFAULT-floor capability carries copy today
    settingsValue = { [name]: "false" };
    const res = await requireFeature(name, CTX);
    const body = await res!.json();
    expect(body.code).toBe("feature-off");
    expect(body.error).toBe(`${getFeatureSpec(name).label} is turned off for this district.`);
  });
});

/**
 * A capability that lost its district switch must not keep obeying the row a
 * district wrote while it had one — that would leave it off with no control
 * left anywhere to turn it back on.
 */
describe("capabilities without a district switch", () => {
  it("ignore a stored off, following only the master AI switch", async () => {
    settingsValue = { aiReviewWritingEnabled: "false" };
    expect((await resolveFeatureStates(CTX)).aiReviewWritingEnabled.enabled).toBe(true);
    expect(await requireFeature("aiReviewWritingEnabled", CTX)).toBeNull();

    settingsValue = { aiReviewWritingEnabled: "true", [AI_ENABLED_KEY]: "false" };
    expect((await resolveFeatureStates(CTX)).aiReviewWritingEnabled.enabled).toBe(false);
  });
});

/**
 * A beta is the platform's to hand out: the district's own switch only counts
 * once the district has been granted it, and anything short of a readable
 * grant list is no grant.
 */
describe("beta capabilities", () => {
  const beta = BETA_FEATURE_NAMES[0];
  const nonBeta = FEATURE_NAMES.find((n) => !getFeatureSpec(n).beta && !getFeatureSpec(n).requiresAi)!;

  it("exist, or this block tests nothing", () => {
    expect(beta).toBeDefined();
  });

  it("stay off without a grant even when the district switched them on", async () => {
    settingsValue = { [beta]: "true" };
    const state = (await resolveFeatureStates(CTX))[beta];
    expect(state).toEqual({ visible: false, locked: false, enabled: false, granted: false });
    expect((await requireFeature(beta, CTX))?.status).toBe(403);
  });

  it("follow the district's own switch once granted", async () => {
    betaGrants = [beta];
    settingsValue = { [beta]: "true" };
    expect((await resolveFeatureStates(CTX))[beta].enabled).toBe(true);
    expect(await requireFeature(beta, CTX)).toBeNull();

    settingsValue = { [beta]: "false" };
    const state = (await resolveFeatureStates(CTX))[beta];
    expect(state.enabled).toBe(false);
    expect(state.granted).toBe(true);
  });

  it("take their registry default once granted, when the district never chose", async () => {
    const defaultOn = BETA_FEATURE_NAMES.filter((n) => {
      const spec = getFeatureSpec(n);
      return spec.default && !spec.requiresAi;
    });
    // None today: YouTube playback, the one such beta, graduated. The rule
    // still holds for the next one.
    if (defaultOn.length === 0) return;
    settingsValue = {};
    betaGrants = defaultOn;
    const states = await resolveFeatureStates(CTX);
    for (const name of defaultOn) expect(states[name].enabled, name).toBe(true);
  });

  it("grant nothing when the registry read fails or holds junk", async () => {
    settingsValue = { [beta]: "true" };
    for (const junk of [new Error("control db down"), null, beta, { [beta]: true }]) {
      betaGrants = junk;
      expect((await resolveFeatureStates(CTX))[beta].enabled, String(junk)).toBe(false);
      expect((await requireFeature(beta, CTX))?.status, String(junk)).toBe(403);
    }
  });

  it("leave non-betas alone and cost one registry read for the whole batch", async () => {
    settingsValue = { [nonBeta]: "true" };
    const states = await resolveFeatureStates(CTX);
    expect(states[nonBeta]).toEqual({ visible: true, locked: false, enabled: true, granted: true });
    expect(registryReads).toHaveLength(1);
  });

  it("skip the registry read entirely when resolving one non-beta", async () => {
    settingsValue = { [nonBeta]: "true" };
    expect(await requireFeature(nonBeta, CTX)).toBeNull();
    expect(registryReads).toHaveLength(0);
  });
});

/**
 * `showSummary` (the summary page and PDF) lays out the item summaries, so it
 * must follow the Summary Maker — including its beta grant — everywhere it is
 * checked, not just where the settings page happens to nest the checkbox.
 */
describe("capabilities with a requirement", () => {
  it("follow the capability they require, in the batch and one at a time", async () => {
    betaGrants = ["aiItemSummaryEnabled"];
    settingsValue = { showSummary: "true", aiItemSummaryEnabled: "true" };
    expect((await resolveFeatureStates(CTX)).showSummary.enabled).toBe(true);
    expect(await requireFeature("showSummary", CTX)).toBeNull();

    settingsValue = { showSummary: "true", aiItemSummaryEnabled: "false" };
    expect((await resolveFeatureStates(CTX)).showSummary).toMatchObject({ visible: false, enabled: false });
    expect((await requireFeature("showSummary", CTX))?.status).toBe(403);
  });

  it("go off when the required beta is not granted", async () => {
    betaGrants = [];
    settingsValue = { showSummary: "true", aiItemSummaryEnabled: "true" };
    expect((await resolveFeatureStates(CTX)).showSummary.enabled).toBe(false);
    expect((await requireFeature("showSummary", CTX))?.status).toBe(403);
  });
});
