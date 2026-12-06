import { beforeEach, describe, expect, it, vi } from "vitest";

const getTenantSetting = vi.fn();
vi.mock("./settings", () => ({
  getTenantSetting: (...args: unknown[]) => getTenantSetting(...args),
}));

import {
  getMinutesSpeakerPeople,
  meetingStarAssignments,
  resolveVotesLastMemberId,
  type BoardRosterMember,
} from "./board-roster";
import { buildStarAssignments, VOTES_LAST_NONE, VOTES_LAST_SETTING_KEY } from "./motion-star";
import { PLATFORM_ADMIN_USER_ID } from "./platform-admin";
import type { TenantDatabase } from "./db/tenant-db";

const alice: BoardRosterMember = { id: "u-alice", name: "Alice Example", role: "BOARD_MEMBER" };
const bob: BoardRosterMember = { id: "u-bob", name: "Bob Example", role: "BOARD_MEMBER" };
const pat: BoardRosterMember = { id: "u-pat", name: "Pat President", role: "BOARD_PRESIDENT" };
const quinn: BoardRosterMember = { id: "u-quinn", name: "Quinn President", role: "BOARD_PRESIDENT" };

beforeEach(() => {
  getTenantSetting.mockReset();
  getTenantSetting.mockResolvedValue(null);
});

describe("resolveVotesLastMemberId", () => {
  it("reads the saved choice from the tenant's own settings", async () => {
    getTenantSetting.mockResolvedValue(bob.id);
    await expect(resolveVotesLastMemberId([alice, bob, pat], "tenant-1")).resolves.toBe(bob.id);
    expect(getTenantSetting).toHaveBeenCalledWith(VOTES_LAST_SETTING_KEY, "tenant-1");
  });

  it("prefers a saved member over a sole board president", async () => {
    getTenantSetting.mockResolvedValue(alice.id);
    await expect(resolveVotesLastMemberId([alice, pat], "tenant-1")).resolves.toBe(alice.id);
  });

  it("honours an explicit choice of nobody, even with one president", async () => {
    getTenantSetting.mockResolvedValue(VOTES_LAST_NONE);
    await expect(resolveVotesLastMemberId([alice, pat], "tenant-1")).resolves.toBeNull();
  });

  it("ignores a saved id that is no longer on the board and falls back to the president", async () => {
    getTenantSetting.mockResolvedValue("u-former-member");
    await expect(resolveVotesLastMemberId([alice, pat], "tenant-1")).resolves.toBe(pat.id);
  });

  it("ignores a stale saved id and pins nobody when there is no single president", async () => {
    getTenantSetting.mockResolvedValue("u-former-member");
    await expect(resolveVotesLastMemberId([alice, bob], "tenant-1")).resolves.toBeNull();
  });

  it("falls back to the board president when exactly one person holds the role", async () => {
    await expect(resolveVotesLastMemberId([alice, pat, bob], "tenant-1")).resolves.toBe(pat.id);
  });

  it("pins nobody when two people hold BOARD_PRESIDENT", async () => {
    await expect(resolveVotesLastMemberId([pat, alice, quinn], "tenant-1")).resolves.toBeNull();
  });

  it("pins nobody when no one holds BOARD_PRESIDENT", async () => {
    await expect(resolveVotesLastMemberId([alice, bob], "tenant-1")).resolves.toBeNull();
  });

  it("returns null for an empty roster", async () => {
    await expect(resolveVotesLastMemberId([], "tenant-1")).resolves.toBeNull();
  });

  it("skips the settings read with no tenant and uses the role rule", async () => {
    await expect(resolveVotesLastMemberId([alice, pat], null)).resolves.toBe(pat.id);
    expect(getTenantSetting).not.toHaveBeenCalled();
  });
});

/** A stand-in for `db.select(...).from(...).where(...)` that resolves to `rows`. */
function selectDb(rows: BoardRosterMember[]): TenantDatabase {
  const where = vi.fn().mockResolvedValue(rows);
  const from = vi.fn(() => ({ where }));
  return { select: vi.fn(() => ({ from })) } as unknown as TenantDatabase;
}

describe("getMinutesSpeakerPeople", () => {
  it("drops the platform admin's shadow row and keeps everyone else in order", async () => {
    const admin: BoardRosterMember = { id: "u-admin", name: "Dana Admin", role: "ADMIN" };
    const shadow: BoardRosterMember = {
      id: PLATFORM_ADMIN_USER_ID,
      name: "Platform Admin",
      role: "SUPERUSER",
    };
    const people = await getMinutesSpeakerPeople(selectDb([alice, shadow, admin, pat]));
    expect(people).toEqual([alice, admin, pat]);
  });

  it("returns an empty list when the district has no one in those roles", async () => {
    await expect(getMinutesSpeakerPeople(selectDb([]))).resolves.toEqual([]);
  });
});

describe("meetingStarAssignments", () => {
  it("returns null when the meeting does not exist", async () => {
    const db = {
      query: { meetings: { findFirst: vi.fn().mockResolvedValue(undefined) } },
    } as unknown as TenantDatabase;
    await expect(
      meetingStarAssignments(db, "m-missing", [{ id: alice.id, name: alice.name }], null)
    ).resolves.toBeNull();
  });

  it("computes the rotation from every section and item the query returns", async () => {
    const sections = [
      { id: "s-1", motion: "Approve the consent agenda", items: [] },
      {
        id: "s-2",
        motion: "",
        items: [
          { id: "i-1", recommendedAction: "Approve the bid", recommendedActionType: "MOTION" },
          { id: "i-2", recommendedAction: "", recommendedActionType: "MOTION" },
          { id: "i-3", recommendedAction: "Adopt the policy", recommendedActionType: "MOTION" },
        ],
      },
    ];
    const findFirst = vi.fn().mockResolvedValue({ id: "m-1", sections });
    const db = { query: { meetings: { findFirst } } } as unknown as TenantDatabase;
    const members = [alice, bob, pat].map(({ id, name }) => ({ id, name }));

    const result = await meetingStarAssignments(db, "m-1", members, pat.id);

    expect(result).toEqual(buildStarAssignments("m-1", sections, members, pat.id));
    expect(Object.keys(result ?? {}).length).toBeGreaterThan(0);
    expect(Object.values(result ?? {})).not.toContain(pat.id);
  });
});
