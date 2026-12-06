import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MeetingStatus, Role } from "../types";

/**
 * The command panel's candidate query fetches two dozen meetings near today
 * instead of the district's whole agenda history. Doing that means moving the
 * visibility filter from JavaScript (applied to every row AFTER loading) into
 * SQL (applied BEFORE the limit), and those have to agree exactly.
 *
 * If they do not, the failure is quiet: a role whose statuses are computed too
 * narrowly simply stops being offered meetings it used to resolve, and the
 * panel answers "I couldn't find that meeting" for an agenda that is right
 * there. Nothing throws.
 *
 * So the assertion below is equivalence, not a hand-written table. `oldFilter`
 * is the predicate `getAllMeetings` applies row by row, transcribed; the test
 * walks every role against every status and requires the two to return the same
 * answer. A change to either rule that is not mirrored in the other fails here.
 *
 * Ordering is the other half and is covered by `resolve.test.ts`, which still
 * owns `selectCandidateMeetings` — the query hands it the same ascending shape
 * `getAllMeetings` did, so that logic is untouched.
 *
 * Databases are mocked; what is under test is the predicate, not Postgres.
 */

let audience = "PRESIDENT";

vi.mock("../tenant", () => ({
  getTenantContext: async () => ({ id: "t1", plan: "DEFAULT", slug: "d" }),
  getTenantId: async () => "t1",
}));

vi.mock("../settings", () => ({
  getTenantSetting: async () => audience,
  getTenantSettings: async () => ({}),
}));

vi.mock("./tenant-db", () => ({
  getTenantDb: async () => {
    throw new Error("getTenantDb() must not be reached by the status predicate");
  },
}));

const { visibleStatusesForList } = await import("./queries");
const { canViewDraftMeeting } = await import("../permissions");
const { canPreviewReviewMeeting } = await import("../review-preview");

const ROLES: Role[] = [
  "PLATFORM_ADMIN",
  "SUPERUSER",
  "ADMIN",
  "STAFF",
  "BOARD_PRESIDENT",
  "BOARD_MEMBER",
  "READER",
];

const STATUSES: MeetingStatus[] = ["PUBLISHED", "REVIEW", "DRAFT", "ARCHIVED"];

/**
 * The row-by-row predicate `getAllMeetings` applies, transcribed for an
 * AUTHENTICATED caller. PUBLISHED is unconditional here because the
 * publish-delay embargo short-circuits on `if (user) return true`.
 */
function oldFilter(status: MeetingStatus, user: { id: string; role: Role }): boolean {
  if (status === "PUBLISHED") return true;
  if (user.role === "READER") return false;
  if (status === "REVIEW") {
    return (
      canViewDraftMeeting(user) ||
      canPreviewReviewMeeting(user.role, audience as "PRESIDENT" | "BOARD")
    );
  }
  return canViewDraftMeeting(user);
}

describe("visibleStatusesForList", () => {
  beforeEach(() => {
    audience = "PRESIDENT";
  });

  it.each(["PRESIDENT", "BOARD"])(
    "matches the row-by-row filter for every role and status (audience %s)",
    async (setting) => {
      audience = setting;
      for (const role of ROLES) {
        const user = { id: `u-${role}`, role };
        const allowed = await visibleStatusesForList(user);
        for (const status of STATUSES) {
          expect(
            allowed.includes(status),
            `${role} / ${status} / audience ${setting}`
          ).toBe(oldFilter(status, user));
        }
      }
    }
  );

  it("gives a READER published meetings and nothing else", async () => {
    const allowed = await visibleStatusesForList({ id: "u", role: "READER" });
    expect(allowed).toEqual(["PUBLISHED"]);
  });

  it("keeps ARCHIVED with DRAFT, which is where the old filter left it", async () => {
    // ARCHIVED has no writer of its own today, so it falls through to the DRAFT
    // answer rather than having a rule. Pinned so a future ARCHIVED feature has
    // to decide deliberately instead of inheriting this by accident.
    const staff = await visibleStatusesForList({ id: "u", role: "STAFF" });
    expect(staff).toContain("DRAFT");
    expect(staff).toContain("ARCHIVED");

    const president = await visibleStatusesForList({ id: "u", role: "BOARD_PRESIDENT" });
    expect(president).not.toContain("DRAFT");
    expect(president).not.toContain("ARCHIVED");
  });

  it("opens REVIEW to a board member only when the district shares it with the board", async () => {
    const member = { id: "u", role: "BOARD_MEMBER" as const };

    audience = "PRESIDENT";
    expect(await visibleStatusesForList(member)).not.toContain("REVIEW");

    audience = "BOARD";
    expect(await visibleStatusesForList(member)).toContain("REVIEW");
  });

  it("gives a board president REVIEW regardless of the audience setting", async () => {
    const president = { id: "u", role: "BOARD_PRESIDENT" as const };
    for (const setting of ["PRESIDENT", "BOARD"]) {
      audience = setting;
      expect(await visibleStatusesForList(president)).toContain("REVIEW");
    }
  });
});
