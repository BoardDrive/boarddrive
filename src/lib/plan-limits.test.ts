import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The rules a plan imposes outside the capability registry: FREE's one
 * release, and Drive connect.
 *
 * Neither is a capability, so neither is covered by features.test.ts — FREE
 * clears the CORE floor for everything there, which is the point. What is
 * asserted here is that the rules bite for FREE, cost nothing for everyone
 * else, and hold the way the tier intends: the release is claimed once, by
 * leaving DRAFT, and is never handed back.
 */

let plan: string | null = "FREE";
vi.mock("@/lib/tenant", () => ({ getTenantPlan: async () => plan }));

// The denials ask where to send someone who wants to upgrade, which reaches
// the tenant headers. The destination itself is not what these tests are about.
vi.mock("@/lib/billing/upgrade-path", () => ({
  upgradePath: async () => "/board/admin/settings/billing",
}));

const {
  FREE_RELEASED_MEETING_KEY,
  claimFreeRelease,
  driveConnectDenial,
  freeCreateStatusDenial,
  freeExportDenial,
  freeReleaseDenial,
  getFreeReleasedMeetingId,
} = await import("./plan-limits");

/**
 * A tenant DB with one settings table and one meeting.
 *
 * The insert honours ON CONFLICT DO NOTHING on the key, which is what makes
 * the claim atomic in Postgres; the meeting lookup answers `meetingStatus`.
 */
function fakeDb(meetingStatus: string | null = "DRAFT") {
  const settings = new Map<string, string>();
  const insert = vi.fn(() => ({
    values: (row: { key: string; value: string }) => ({
      onConflictDoNothing: async () => {
        if (!settings.has(row.key)) settings.set(row.key, row.value);
      },
    }),
  }));
  const db = {
    insert,
    query: {
      settings: {
        findFirst: async () =>
          settings.has(FREE_RELEASED_MEETING_KEY)
            ? { value: settings.get(FREE_RELEASED_MEETING_KEY)! }
            : undefined,
      },
      meetings: {
        findFirst: async () => (meetingStatus ? { status: meetingStatus } : undefined),
      },
    },
  };
  return { db: db as never, settings, insert };
}

beforeEach(() => {
  plan = "FREE";
});

describe("claimFreeRelease", () => {
  it("gives the release to the first meeting and refuses every other", async () => {
    const { db } = fakeDb();
    expect(await claimFreeRelease(db, "m1")).toEqual({ claimed: true });
    expect(await claimFreeRelease(db, "m2")).toEqual({ claimed: false, heldBy: "m1" });
    expect(await getFreeReleasedMeetingId(db)).toBe("m1");
  });

  it("lets the released meeting claim again, so republishing it works", async () => {
    // Unpublish → edit → republish of the SAME meeting is allowed; it is a
    // second meeting that is not.
    const { db } = fakeDb();
    await claimFreeRelease(db, "m1");
    expect(await claimFreeRelease(db, "m1")).toEqual({ claimed: true });
  });
});

describe("freeReleaseDenial", () => {
  it("claims the slot for the first meeting to leave DRAFT", async () => {
    const { db, settings } = fakeDb();
    expect(await freeReleaseDenial(db, "FREE", "m1")).toBeNull();
    expect(settings.get(FREE_RELEASED_MEETING_KEY)).toBe("m1");
  });

  it("refuses a second meeting with a way out", async () => {
    const { db } = fakeDb();
    await freeReleaseDenial(db, "FREE", "m1");
    const denial = await freeReleaseDenial(db, "FREE", "m2");
    expect(denial).not.toBeNull();
    expect(denial!.status).toBe(403);
    await expect(denial!.json()).resolves.toMatchObject({
      code: "free-release-used",
      upgradeUrl: "/board/admin/settings/billing",
    });
  });

  it("never frees the slot — the stored id is all that counts", async () => {
    // Unpublishing or deleting the released meeting changes nothing here:
    // the slot is a settings row, not the meeting's status or publishedAt.
    const { db } = fakeDb();
    await freeReleaseDenial(db, "FREE", "m1");
    expect(await freeReleaseDenial(db, "FREE", "m2")).not.toBeNull();
    expect(await freeReleaseDenial(db, "FREE", "m3")).not.toBeNull();
  });

  it("costs every paid plan nothing", async () => {
    for (const p of ["CORE", "CORE_PORTAL", "CORE_PRO", "CORE_PORTAL_PRO", "LITE", "DEFAULT", "PRO", null]) {
      const { db, insert } = fakeDb();
      expect(await freeReleaseDenial(db, p, "m1"), String(p)).toBeNull();
      expect(insert, String(p)).not.toHaveBeenCalled();
    }
  });
});

describe("freeExportDenial", () => {
  it("refuses a draft that is not the released meeting", async () => {
    const { db } = fakeDb("DRAFT");
    await claimFreeRelease(db, "released");
    const denial = await freeExportDenial(db, "other");
    expect(denial!.status).toBe(403);
    await expect(denial!.json()).resolves.toMatchObject({ code: "free-export-unreleased" });
  });

  it("refuses every draft before the release is used", async () => {
    const { db } = fakeDb("DRAFT");
    expect(await freeExportDenial(db, "m1")).not.toBeNull();
  });

  it("allows the released meeting, even back in DRAFT after unpublishing", async () => {
    const { db } = fakeDb("DRAFT");
    await claimFreeRelease(db, "m1");
    expect(await freeExportDenial(db, "m1")).toBeNull();
  });

  it("allows any meeting already out of DRAFT — public notice stays printable", async () => {
    // From a paid period, or the seeded example: already posted.
    for (const status of ["REVIEW", "PUBLISHED"]) {
      const { db } = fakeDb(status);
      await claimFreeRelease(db, "released");
      expect(await freeExportDenial(db, "older"), status).toBeNull();
    }
  });

  it("leaves a missing meeting to the route's own 404", async () => {
    const { db } = fakeDb(null);
    expect(await freeExportDenial(db, "gone")).toBeNull();
  });

  it("costs every paid plan nothing", async () => {
    for (const p of ["CORE", "CORE_PORTAL_PRO", "DEFAULT", "PRO"]) {
      plan = p;
      const { db } = fakeDb("DRAFT");
      expect(await freeExportDenial(db, "m1"), p).toBeNull();
    }
  });
});

describe("freeCreateStatusDenial", () => {
  it("lets FREE create drafts only", () => {
    for (const status of [undefined, null, "", "DRAFT"]) {
      expect(freeCreateStatusDenial("FREE", status), String(status)).toBeNull();
    }
    expect(freeCreateStatusDenial("FREE", "REVIEW")!.status).toBe(403);
  });

  it("leaves every paid plan alone", () => {
    for (const p of ["CORE", "CORE_PORTAL_PRO", "DEFAULT"]) {
      expect(freeCreateStatusDenial(p, "REVIEW"), p).toBeNull();
    }
  });
});

describe("driveConnectDenial", () => {
  it("refuses every plan without the Pro add-on, with a way out", async () => {
    for (const p of ["FREE", "CORE", "CORE_PORTAL", "LITE", "DEFAULT", "ENTERPRISE", null, undefined]) {
      const denial = await driveConnectDenial(p);
      expect(denial, String(p)).not.toBeNull();
      expect(denial!.status, String(p)).toBe(403);
      await expect(denial!.json()).resolves.toMatchObject({
        code: "plan-no-drive",
        upgradeUrl: "/board/admin/settings/billing",
      });
    }
  });

  it("allows every plan carrying Pro", async () => {
    for (const p of ["PRO", "CORE_PRO", "CORE_PORTAL_PRO"]) {
      expect(await driveConnectDenial(p), p).toBeNull();
    }
  });
});
