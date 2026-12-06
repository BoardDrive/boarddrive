import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * FREE's trial in the capability resolver: the three `freeOnReleasedMeeting`
 * entries clear their PRO floor on the district's released meeting, and on no
 * other meeting, plan or capability.
 */

let plan = "FREE";
let releasedMeetingId: string | null = "released";

// Every toggle on, master AI switch on: what is under test is the plan lock.
// No gateway credential lookup here: these tests are about the district's
// switches. src/lib/ai-credentials.test.ts covers "no credential → AI off".
vi.mock("@/lib/ai-credentials", () => ({
  aiCredentialsAvailable: async () => true,
}));

vi.mock("@/lib/settings", () => ({
  getTenantSetting: vi.fn(async () => "true"),
  getTenantSettings: vi.fn(async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, "true"]))),
}));
vi.mock("@/lib/ai-settings", () => ({ AI_ENABLED_KEY: "aiEnabled", isAiEnabled: async () => true }));
vi.mock("@/lib/tenant", () => ({
  getTenantContext: vi.fn(async () => ({ id: "t1", plan })),
  getTenantSlug: vi.fn(async () => "t1"),
  getTenantById: vi.fn(async () => ({ betaFeatures: [] })),
}));
vi.mock("@/lib/db/tenant-db", () => ({ getTenantDb: async () => ({}) }));
vi.mock("@/lib/plan-limits", () => ({
  getFreeReleasedMeetingId: async () => releasedMeetingId,
  getFreeReleasedMeeting: async () =>
    releasedMeetingId
      ? { id: releasedMeetingId, title: "Regular Meeting", date: "2026-11-05", url: "/t1/meetings/released/edit" }
      : null,
}));

const { featureEnabled, requireFeature, resolveFeatureStates } = await import("./features-server");

const TRIAL = ["showGenerateNarrative", "aiMeetingFeedbackEnabled", "aiMinutesReviewEnabled"] as const;

beforeEach(() => {
  plan = "FREE";
  releasedMeetingId = "released";
});

describe("FREE's trial tools", () => {
  it("work on the released meeting", async () => {
    for (const key of TRIAL) {
      expect(await featureEnabled(key, { meetingId: "released" }), key).toBe(true);
      expect(await requireFeature(key, { meetingId: "released" }), key).toBeNull();
    }
  });

  it("stay locked on any other meeting, and with no meeting named", async () => {
    for (const key of TRIAL) {
      expect(await featureEnabled(key, { meetingId: "other" }), key).toBe(false);
      expect(await featureEnabled(key), key).toBe(false);
      const denial = await requireFeature(key, { meetingId: "other" });
      await expect(denial!.json()).resolves.toMatchObject({ code: "plan-locked" });
    }
  });

  it("name the released meeting, link to it, and point at the upgrade", async () => {
    const denial = await requireFeature("aiMeetingFeedbackEnabled", { meetingId: "other" });
    const body = await denial!.json();
    expect(body.error).toContain("Regular Meeting");
    expect(body.error).toMatch(/upgrade/i);
    expect(body.releasedMeeting).toMatchObject({ id: "released", url: "/t1/meetings/released/edit" });
    expect(body.upgradeUrl).toBe("/t1/admin/settings/billing");
  });

  it("stay locked before the release is used", async () => {
    releasedMeetingId = null;
    for (const key of TRIAL) {
      expect(await featureEnabled(key, { meetingId: "m1" }), key).toBe(false);
    }
  });

  it("do not unlock any other Pro capability on the released meeting", async () => {
    for (const key of ["aiItemSummaryEnabled", "aiPodcastEnabled", "aiTargetedReviewEnabled"] as const) {
      expect(await featureEnabled(key, { meetingId: "released" }), key).toBe(false);
    }
  });

  it("do not reach a paid plan without Pro", async () => {
    plan = "CORE_PORTAL";
    for (const key of TRIAL) {
      expect(await featureEnabled(key, { meetingId: "released" }), key).toBe(false);
    }
  });

  it("resolve the same way in the bulk resolver the editor reads", async () => {
    const onReleased = await resolveFeatureStates({ tenantId: "t1", plan: "FREE", meetingId: "released" });
    const elsewhere = await resolveFeatureStates({ tenantId: "t1", plan: "FREE", meetingId: "other" });
    for (const key of TRIAL) {
      expect(onReleased[key].enabled, key).toBe(true);
      expect(elsewhere[key].locked, key).toBe(true);
    }
    expect(onReleased.aiPodcastEnabled.locked).toBe(true);
  });
});
