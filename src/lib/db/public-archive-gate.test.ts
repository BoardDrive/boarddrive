import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The public archive mode, at the two server functions every public surface
 * goes through:
 *
 *   - `getPublicArchiveMode()` — what applies to this district: its stored
 *     choice (or the old `hideFromPublic` switch when never saved), capped by
 *     its plan. Read by the archive page and search, the meeting page, the
 *     sidebar and the public-notice email.
 *   - `meetingAccessDenied(row, user, surface)` — every anonymous-reachable
 *     meeting route. Only the agenda PDF route asks for the `"pdf"` surface.
 *
 * The cap is the property worth having: a Core district that stored "full"
 * while it had the Portal must not keep the full portal after dropping it.
 * The pure rules are in public-archive.test.ts; this file checks they are
 * what the server actually applies. The databases are mocked.
 */

let plan = "DEFAULT";
let tenantId: string | null = "t1";
const settingsRead = vi.fn<(keys: string[], id: string) => Promise<Record<string, string | null>>>();
const settingRead = vi.fn<(key: string, id: string) => Promise<string | null>>();

vi.mock("../tenant", () => ({
  getTenantContext: async () => ({ id: tenantId, plan, slug: "d" }),
  getTenantId: async () => tenantId,
}));

vi.mock("../settings", () => ({
  // Unset by default: publicViewDelayHours → no embargo, review audience unset.
  getTenantSetting: (key: string, id: string) => settingRead(key, id),
  getTenantSettings: (keys: string[], id: string) => settingsRead(keys, id),
}));

// Only FREE's per-meeting rule opens a tenant handle, to read the released
// meeting; that read is stubbed below. Any other path reaching it is a bug.
vi.mock("./tenant-db", () => ({ getTenantDb: async () => ({}) }));
let releasedMeetingId: string | null = null;
vi.mock("@/lib/plan-limits", () => ({
  getFreeReleasedMeetingId: async () => releasedMeetingId,
}));

const {
  getArchivePortalMeetingId,
  getPublicArchiveMode,
  getPublicViewGate,
  meetingAccessDenied,
} = await import("./queries");

function stored(publicArchiveMode: string | null, hideFromPublic: string | null = null) {
  settingsRead.mockResolvedValue({ publicArchiveMode, hideFromPublic, publicViewDelayHours: "0" });
}

const PAST_PUBLISHED = { id: "m0", status: "PUBLISHED" as const, date: "2020-01-01", time: "7:00 PM" };
const NO_PORTAL = ["CORE", "CORE_PRO", "LITE"];
const WITH_PORTAL = ["CORE_PORTAL", "CORE_PORTAL_PRO", "DEFAULT", "PRO"];

beforeEach(() => {
  plan = "DEFAULT";
  tenantId = "t1";
  settingRead.mockReset();
  settingRead.mockResolvedValue(null);
  releasedMeetingId = null;
  settingsRead.mockReset();
  stored(null);
});

describe("getPublicArchiveMode", () => {
  it("is hidden by default on every plan", async () => {
    for (const p of ["FREE", ...NO_PORTAL, ...WITH_PORTAL]) {
      plan = p;
      expect(await getPublicArchiveMode(), p).toBe("hidden");
    }
  });

  it("returns the stored choice with the Portal", async () => {
    for (const p of WITH_PORTAL) {
      plan = p;
      for (const mode of ["hidden", "pdf", "full"]) {
        stored(mode);
        expect(await getPublicArchiveMode(), `${p} ${mode}`).toBe(mode);
      }
    }
  });

  it("caps a stored 'full' at 'pdf' without the Portal, so dropping it cannot leak", async () => {
    for (const p of NO_PORTAL) {
      plan = p;
      stored("full");
      expect(await getPublicArchiveMode(), p).toBe("pdf");
    }
  });

  it("reads the old switch for a district that never saved the new setting", async () => {
    plan = "CORE_PORTAL";
    stored(null, "false");
    expect(await getPublicArchiveMode()).toBe("full");
    stored(null, "true");
    expect(await getPublicArchiveMode()).toBe("hidden");

    // A LITE district keeps the never-public archive it had, even with a
    // "visible" row left from an earlier plan; a Core one gets PDFs (capped).
    plan = "LITE";
    stored(null, "false");
    expect(await getPublicArchiveMode()).toBe("hidden");
    plan = "CORE";
    expect(await getPublicArchiveMode()).toBe("pdf");
  });

  it("gives FREE the full portal on its released meeting only", async () => {
    plan = "FREE";
    stored("full");
    releasedMeetingId = "released";
    expect(await getPublicArchiveMode("released")).toBe("full");
    // Every other published meeting — a paid period's, the seeded example —
    // is a tile with its PDF. This is what stops cancelling from keeping the
    // portal on a whole archive.
    expect(await getPublicArchiveMode("older")).toBe("pdf");
    // Archive-wide questions (the listing, the sidebar) get the narrower one.
    expect(await getPublicArchiveMode()).toBe("pdf");
  });

  it("gives FREE no portal meeting before its release is used", async () => {
    plan = "FREE";
    stored("full");
    expect(await getPublicArchiveMode("m1")).toBe("pdf");
  });

  it("leaves FREE's pdf and hidden choices as chosen", async () => {
    plan = "FREE";
    releasedMeetingId = "released";
    stored("pdf");
    expect(await getPublicArchiveMode("released")).toBe("pdf");
    stored("hidden");
    expect(await getPublicArchiveMode("released")).toBe("hidden");
  });

  it("refuses to answer without a tenant rather than guessing", async () => {
    // A privacy gate must not be the one that fails open.
    tenantId = null;
    await expect(getPublicArchiveMode()).rejects.toThrow(/no tenant context/i);
  });
});

describe("meetingAccessDenied for an anonymous caller", () => {
  it("serves only the agenda PDF in pdf mode", async () => {
    plan = "CORE_PORTAL";
    stored("pdf");
    expect(await meetingAccessDenied(PAST_PUBLISHED, null, "pdf")).toBe(false);
    // Every other surface — agenda page, items, attachments, minutes — is
    // Portal content and stays closed.
    expect(await meetingAccessDenied(PAST_PUBLISHED, null, "full")).toBe(true);
    expect(await meetingAccessDenied(PAST_PUBLISHED, null)).toBe(true);
  });

  it("defaults a route that names no surface to the strictest answer", async () => {
    // A Core district is never above pdf mode, so a route that forgets to pass
    // a surface must not serve it anything beyond the PDF.
    plan = "CORE";
    stored("full");
    expect(await meetingAccessDenied(PAST_PUBLISHED, null)).toBe(true);
    expect(await meetingAccessDenied(PAST_PUBLISHED, null, "pdf")).toBe(false);
  });

  it("serves everything under the full portal", async () => {
    plan = "CORE_PORTAL";
    stored("full");
    expect(await meetingAccessDenied(PAST_PUBLISHED, null)).toBe(false);
    expect(await meetingAccessDenied(PAST_PUBLISHED, null, "pdf")).toBe(false);
  });

  it("serves nothing when hidden, the PDF included", async () => {
    plan = "CORE_PORTAL_PRO";
    stored("hidden");
    expect(await meetingAccessDenied(PAST_PUBLISHED, null, "pdf")).toBe(true);
    expect(await meetingAccessDenied(PAST_PUBLISHED, null)).toBe(true);
  });

  it("hides when the mode cannot be resolved", async () => {
    tenantId = null;
    expect(await meetingAccessDenied(PAST_PUBLISHED, null, "pdf")).toBe(true);
  });

  it("never applies the mode to a signed-in user", async () => {
    plan = "CORE";
    stored("hidden");
    const user = { id: "u1", role: "BOARD_MEMBER" } as Parameters<typeof meetingAccessDenied>[1];
    expect(await meetingAccessDenied(PAST_PUBLISHED, user)).toBe(false);
    expect(settingsRead).not.toHaveBeenCalled();
  });
});

describe("getArchivePortalMeetingId", () => {
  it("names FREE's released meeting when the district chose the full portal", async () => {
    plan = "FREE";
    stored("full");
    releasedMeetingId = "released";
    expect(await getArchivePortalMeetingId()).toBe("released");
  });

  it("names nothing for any other choice or plan", async () => {
    releasedMeetingId = "released";
    plan = "FREE";
    stored("pdf");
    expect(await getArchivePortalMeetingId()).toBeNull();
    for (const p of ["CORE", "CORE_PORTAL", "CORE_PORTAL_PRO"]) {
      plan = p;
      stored("full");
      expect(await getArchivePortalMeetingId(), p).toBeNull();
    }
  });
});

describe("meetingAccessDenied on FREE", () => {
  it("opens the released meeting's page and only the PDF of the others", async () => {
    plan = "FREE";
    stored("full");
    releasedMeetingId = "released";
    expect(await meetingAccessDenied({ ...PAST_PUBLISHED, id: "released" }, null)).toBe(false);
    expect(await meetingAccessDenied({ ...PAST_PUBLISHED, id: "older" }, null)).toBe(true);
    expect(await meetingAccessDenied({ ...PAST_PUBLISHED, id: "older" }, null, "pdf")).toBe(false);
    // A meeting that is not the released one gets the archive-wide answer.
    expect(await meetingAccessDenied(PAST_PUBLISHED, null)).toBe(true);
  });
});

/**
 * The embargo on a PUBLISHED meeting counts back from the meeting's start, and
 * "6:00 PM" is the DISTRICT's wall clock. The gate used to read it as Central
 * for everyone, so an Eastern district's agenda opened an hour after the
 * dashboard's countdown said it would.
 *
 * Asserted through `meetingAccessDenied` rather than `isPubliclyVisible` alone:
 * the pure function is correct with any zone it is handed, and the bug was a
 * caller that did not hand it one.
 */
describe("meetingAccessDenied reads the meeting time in the district's zone", () => {
  // 6:00 PM on 2026-10-07: Eastern (EDT) 22:00Z, Central (CDT) 23:00Z,
  // Pacific (PDT) 01:00Z on the 8th. A 24-hour delay opens it a day earlier.
  const meeting = { id: "m1", status: "PUBLISHED" as const, date: "2026-10-07", time: "6:00 PM" };

  // Plan is DEFAULT (the Portal), so a stored "full" archive is open to anonymous
  // visitors and the embargo is the only thing left deciding.
  function district(opts: { timeZone: string | null; delay?: string }) {
    settingsRead.mockResolvedValue({
      publicArchiveMode: "full",
      hideFromPublic: null,
      publicViewDelayHours: opts.delay ?? "24",
    });
    settingRead.mockImplementation(async (key) => {
      if (key === "publicViewDelayHours") return opts.delay ?? "24";
      if (key === "timeZone") return opts.timeZone;
      return null;
    });
  }
  const denied = async (nowIso: string) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowIso));
    return meetingAccessDenied(meeting, null);
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens an Eastern district's agenda at 22:00Z, not 23:00Z", async () => {
    district({ timeZone: "America/New_York" });
    expect(await denied("2026-10-06T21:59:00Z")).toBe(true);
    expect(await denied("2026-10-06T22:00:00Z")).toBe(false);
  });

  it("holds a Pacific district's agenda past Central's instant", async () => {
    district({ timeZone: "America/Los_Angeles" });
    expect(await denied("2026-10-07T00:30:00Z")).toBe(true);
    expect(await denied("2026-10-07T01:00:00Z")).toBe(false);
  });

  it("applies the same zone on the PDF-only surface", async () => {
    // The embargo is not a Portal rule: a PDF tile opens at the same instant.
    district({ timeZone: "America/New_York" });
    settingsRead.mockResolvedValue({ publicArchiveMode: "pdf", hideFromPublic: null, publicViewDelayHours: "24" });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-06T21:59:00Z"));
    expect(await meetingAccessDenied(meeting, null, "pdf")).toBe(true);
    vi.setSystemTime(new Date("2026-10-06T22:00:00Z"));
    expect(await meetingAccessDenied(meeting, null, "pdf")).toBe(false);
  });

  it("treats a district with no zone as Central, as before", async () => {
    district({ timeZone: null });
    expect(await denied("2026-10-06T22:59:00Z")).toBe(true);
    expect(await denied("2026-10-06T23:00:00Z")).toBe(false);
  });

  it("treats a stored zone the runtime cannot format as Central rather than throwing", async () => {
    district({ timeZone: "Mars/Olympus_Mons" });
    expect(await denied("2026-10-06T22:59:00Z")).toBe(true);
    expect(await denied("2026-10-06T23:00:00Z")).toBe(false);
  });

  it("still fails open on an unparseable time, in any zone", async () => {
    district({ timeZone: "America/New_York" });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    expect(await meetingAccessDenied({ ...meeting, time: "" }, null)).toBe(false);
  });

  it("stays anonymous-only: a signed-in user is never held back or charged a settings read", async () => {
    district({ timeZone: "America/New_York" });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-01T00:00:00Z"));
    expect(await meetingAccessDenied(meeting, { id: "u1", role: "BOARD_MEMBER" })).toBe(false);
    expect(settingRead).not.toHaveBeenCalled();
    expect(settingsRead).not.toHaveBeenCalled();
  });

  it("still hides everything when the district requires sign-in, whatever the zone", async () => {
    district({ timeZone: "America/New_York" });
    settingsRead.mockResolvedValue({ publicArchiveMode: "hidden", hideFromPublic: null, publicViewDelayHours: "24" });
    expect(await denied("2026-12-01T00:00:00Z")).toBe(true);
  });

  it("rejects, rather than falling back to Central, when the zone cannot be read", async () => {
    // A west-of-Central district defaulted to Central would open early. A
    // rejection is a 500 on this one request, which is the safe side.
    settingRead.mockImplementation(async (key) => {
      if (key === "publicViewDelayHours") return "24";
      throw new Error("settings read failed");
    });
    settingsRead.mockResolvedValue({ publicArchiveMode: "full", hideFromPublic: null, publicViewDelayHours: "24" });
    await expect(denied("2026-10-06T22:30:00Z")).rejects.toThrow(/settings read failed/);
  });
});

describe("getPublicViewGate", () => {
  it("skips the zone read when there is no delay", async () => {
    settingRead.mockImplementation(async (key) => (key === "publicViewDelayHours" ? "0" : null));
    expect(await getPublicViewGate()).toEqual({ delayHours: 0, timeZone: "America/Chicago" });
    expect(settingRead).not.toHaveBeenCalledWith("timeZone", expect.anything());
  });

  it("returns the district's resolved zone alongside the delay", async () => {
    settingRead.mockImplementation(async (key) =>
      key === "publicViewDelayHours" ? "72" : key === "timeZone" ? "America/Denver" : null
    );
    expect(await getPublicViewGate()).toEqual({ delayHours: 72, timeZone: "America/Denver" });
  });

  it("refuses to answer without a tenant", async () => {
    tenantId = null;
    await expect(getPublicViewGate()).rejects.toThrow(/no tenant context/i);
  });
});
