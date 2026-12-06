import { beforeEach, describe, expect, it, vi } from "vitest";
import { FEATURE_NAMES, type FeatureName } from "@/lib/features";
import type { FeatureState } from "@/lib/features-server";

/**
 * The meeting editor's Tools menu, the nav rail's command panel, the dashboard
 * "Call me" tile and the file viewer's Ask tab all draw from this one config.
 * What is pinned here is the mapping, which is easy to get subtly wrong:
 *
 * - Tools-menu entries follow `.visible` (the district's toggle, plan
 *   ignored) so a below-floor district sees a Pro badge, not a missing entry.
 * - Minutes Review and the three betas follow `.enabled` — there is nowhere to
 *   hang a badge, and a badged control would do nothing.
 * - The three betas also need the master AI switch and pass the per-person
 *   allowlist, which fails closed when the caller is unknown.
 */

const resolveFeatureStates = vi.fn();
const isAiEnabled = vi.fn();
const getTenantSettings = vi.fn();

vi.mock("@/lib/features-server", () => ({
  resolveFeatureStates: (...args: unknown[]) => resolveFeatureStates(...args),
}));
vi.mock("@/lib/ai-settings", () => ({
  isAiEnabled: (...args: unknown[]) => isAiEnabled(...args),
}));
vi.mock("@/lib/settings", () => ({
  getTenantSettings: (...args: unknown[]) => getTenantSettings(...args),
}));

const { getToolsVisibilityConfig, getToolsVisibilityWithStates } = await import("./tools-config");

const ON: FeatureState = { visible: true, locked: false, enabled: true, granted: true };
const OFF: FeatureState = { visible: false, locked: false, enabled: false, granted: true };
/** Switched on by the district, but the plan is below the floor. */
const LOCKED: FeatureState = { visible: true, locked: true, enabled: false, granted: true };

function states(
  fill: FeatureState,
  overrides: Partial<Record<FeatureName, FeatureState>> = {}
): Record<FeatureName, FeatureState> {
  const all = Object.fromEntries(FEATURE_NAMES.map((n) => [n, fill])) as Record<FeatureName, FeatureState>;
  return { ...all, ...overrides };
}

const VISIBLE_KEYS = [
  "aiItemSummaryEnabled",
  "aiTargetedReviewEnabled",
  "aiMeetingFeedbackEnabled",
  "aiPodcastEnabled",
  "aiReviewWritingEnabled",
  "showMoveToReview",
  "showGenerateNarrative",
  "showMotionTracking",
  "showSummary",
  "helpAssistantEnabled",
  "aiConsentActionEnabled",
] as const;

const BETA_KEYS = ["commandBarEnabled", "aiPhoneBriefingEnabled", "aiDocumentChatEnabled"] as const;

beforeEach(() => {
  resolveFeatureStates.mockReset().mockResolvedValue(states(ON));
  isAiEnabled.mockReset().mockResolvedValue(true);
  getTenantSettings.mockReset().mockResolvedValue({});
});

describe("getToolsVisibilityConfig — menu entries", () => {
  it("shows a locked Pro tool (to badge it) when the district has it switched on", async () => {
    resolveFeatureStates.mockResolvedValue(states(LOCKED));
    const tools = await getToolsVisibilityConfig("t1", "FREE", "a@example.org");
    for (const key of VISIBLE_KEYS) expect(tools[key], key).toBe(true);
  });

  it("hides an entry the district switched off", async () => {
    resolveFeatureStates.mockResolvedValue(states(OFF));
    const tools = await getToolsVisibilityConfig("t1", "CORE_PORTAL_PRO", "a@example.org");
    for (const key of VISIBLE_KEYS) expect(tools[key], key).toBe(false);
  });

  it("gives a locked district no Minutes Review tab rather than a dead one", async () => {
    resolveFeatureStates.mockResolvedValue(states(ON, { aiMinutesReviewEnabled: LOCKED }));
    const tools = await getToolsVisibilityConfig("t1", "FREE");
    expect(tools.aiMinutesReviewEnabled).toBe(false);
    expect(tools.aiItemSummaryEnabled).toBe(true);
  });

  it("reports the master AI switch as aiEnabled", async () => {
    isAiEnabled.mockResolvedValue(false);
    const tools = await getToolsVisibilityConfig("t1", "CORE_PORTAL_PRO");
    expect(tools.aiEnabled).toBe(false);
    expect(isAiEnabled).toHaveBeenCalledWith("t1");
  });
});

describe("getToolsVisibilityConfig — betas", () => {
  it("turns each beta on when it is enabled, AI is on and no tester list is set", async () => {
    const tools = await getToolsVisibilityConfig("t1", "CORE_PORTAL_PRO", "a@example.org");
    for (const key of BETA_KEYS) expect(tools[key], key).toBe(true);
  });

  it("turns every beta off with the master AI switch", async () => {
    isAiEnabled.mockResolvedValue(false);
    const tools = await getToolsVisibilityConfig("t1", "CORE_PORTAL_PRO", "a@example.org");
    for (const key of BETA_KEYS) expect(tools[key], key).toBe(false);
  });

  it("follows .enabled, not .visible: a locked beta is off", async () => {
    resolveFeatureStates.mockResolvedValue(states(LOCKED));
    const tools = await getToolsVisibilityConfig("t1", "FREE", "a@example.org");
    for (const key of BETA_KEYS) expect(tools[key], key).toBe(false);
  });

  it("applies each beta's own tester list to the caller", async () => {
    getTenantSettings.mockResolvedValue({
      commandBarEmails: "a@example.org",
      aiPhoneBriefingEmails: "b@example.org",
      aiDocumentChatEmails: "A@Example.org; c@example.org",
    });
    const tools = await getToolsVisibilityConfig("t1", "CORE_PORTAL_PRO", "a@example.org");
    expect(tools.commandBarEnabled).toBe(true);
    expect(tools.aiPhoneBriefingEnabled).toBe(false);
    expect(tools.aiDocumentChatEnabled).toBe(true);
  });

  it("fails a listed beta closed when the caller is not named", async () => {
    getTenantSettings.mockResolvedValue({ aiPhoneBriefingEmails: "b@example.org" });
    const tools = await getToolsVisibilityConfig("t1", "CORE_PORTAL_PRO");
    expect(tools.aiPhoneBriefingEnabled).toBe(false);
    // An unlisted beta is still open to the whole district.
    expect(tools.commandBarEnabled).toBe(true);
  });

  it("reads all three tester lists in one batch for the tenant", async () => {
    await getToolsVisibilityConfig("t1", "CORE_PORTAL_PRO", "a@example.org");
    expect(getTenantSettings).toHaveBeenCalledTimes(1);
    expect(getTenantSettings).toHaveBeenCalledWith(
      ["commandBarEmails", "aiPhoneBriefingEmails", "aiDocumentChatEmails"],
      "t1"
    );
  });
});

describe("getToolsVisibilityWithStates", () => {
  it("passes tenant, plan and meeting through to the resolver and returns its states", async () => {
    const resolved = states(ON, { showSummary: OFF });
    resolveFeatureStates.mockResolvedValue(resolved);
    const out = await getToolsVisibilityWithStates("t1", "FREE", "a@example.org", "m1");
    expect(resolveFeatureStates).toHaveBeenCalledWith({ tenantId: "t1", plan: "FREE", meetingId: "m1" });
    expect(out.states).toBe(resolved);
    expect(out.tools.showSummary).toBe(false);
  });

  it("defaults the plan to DEFAULT", async () => {
    await getToolsVisibilityWithStates("t1");
    expect(resolveFeatureStates).toHaveBeenCalledWith({ tenantId: "t1", plan: "DEFAULT", meetingId: undefined });
  });

  it("skips the tester-list read with no tenant", async () => {
    resolveFeatureStates.mockResolvedValue(states(OFF));
    isAiEnabled.mockResolvedValue(false);
    const { tools } = await getToolsVisibilityWithStates(null, "DEFAULT", "a@example.org");
    expect(getTenantSettings).not.toHaveBeenCalled();
    expect(Object.values(tools).every((v) => v === false)).toBe(true);
  });
});
