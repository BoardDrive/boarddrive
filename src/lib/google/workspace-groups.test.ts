import { describe, expect, it, vi, beforeEach } from "vitest";

const groupsInsert = vi.fn();
const groupsGet = vi.fn();
const groupsDelete = vi.fn();
const membersInsert = vi.fn();
const membersGet = vi.fn();
const membersDelete = vi.fn();
const groupsPatch = vi.fn();

vi.mock("@/lib/settings", () => ({
  getPlatformSetting: vi.fn(),
}));

const getWorkspaceAdminAuth = vi.fn();
vi.mock("./credentials", () => ({
  getWorkspaceAdminAuth: (...args: unknown[]) => getWorkspaceAdminAuth(...args),
}));

vi.mock("@googleapis/admin", () => ({
  admin: () => ({
    groups: { insert: groupsInsert, get: groupsGet, delete: groupsDelete },
    members: { insert: membersInsert, get: membersGet, delete: membersDelete },
  }),
}));
vi.mock("@googleapis/groupssettings", () => ({
  groupssettings: () => ({
    groups: { patch: groupsPatch },
  }),
}));

const {
  shareGroupEmailForSlug,
  workspaceGroupsConfigured,
  driveShareEmailDomain,
  provisionTenantShareGroup,
  deleteTenantShareGroup,
  removeShareGroupMember,
  shareGroupExists,
} = await import("./workspace-groups");
const { getPlatformSetting } = await import("@/lib/settings");

beforeEach(() => {
  vi.unstubAllEnvs();
  getWorkspaceAdminAuth.mockReset();
  groupsInsert.mockReset();
  groupsGet.mockReset();
  groupsDelete.mockReset();
  membersInsert.mockReset();
  membersGet.mockReset();
  membersGet.mockResolvedValue({});
  membersDelete.mockReset();
  groupsPatch.mockReset();
  vi.mocked(getPlatformSetting).mockReset();
  getWorkspaceAdminAuth.mockResolvedValue({});
  groupsPatch.mockResolvedValue({});
  membersInsert.mockResolvedValue({});
});

describe("shareGroupEmailForSlug", () => {
  it("builds slug@domain from env", () => {
    vi.stubEnv("DRIVE_SHARE_EMAIL_DOMAIN", "share.boarddrive.com");
    expect(shareGroupEmailForSlug("Riverbend")).toBe("riverbend@share.boarddrive.com");
  });

  it("throws when domain is not configured", () => {
    expect(() => shareGroupEmailForSlug("riverbend")).toThrow(/DRIVE_SHARE_EMAIL_DOMAIN/);
  });
});

describe("workspaceGroupsConfigured", () => {
  it("is false without env", async () => {
    vi.stubEnv("GOOGLE_WORKSPACE_ADMIN_EMAIL", "admin@boarddrive.com");
    expect(await workspaceGroupsConfigured()).toBe(false);
  });

  it("is true when env and platform key are present", async () => {
    vi.stubEnv("DRIVE_SHARE_EMAIL_DOMAIN", "share.boarddrive.com");
    vi.stubEnv("GOOGLE_WORKSPACE_ADMIN_EMAIL", "admin@boarddrive.com");
    vi.mocked(getPlatformSetting).mockResolvedValue("{}");
    expect(await workspaceGroupsConfigured()).toBe(true);
  });
});

describe("driveShareEmailDomain", () => {
  it("returns trimmed lowercase domain", () => {
    vi.stubEnv("DRIVE_SHARE_EMAIL_DOMAIN", " Share.BoardDrive.com ");
    expect(driveShareEmailDomain()).toBe("share.boarddrive.com");
  });
});

describe("provisionTenantShareGroup", () => {
  beforeEach(() => {
    vi.stubEnv("DRIVE_SHARE_EMAIL_DOMAIN", "share.boarddrive.com");
  });

  it("creates a group and adds the service account as a member", async () => {
    groupsInsert.mockResolvedValue({ data: { id: "gid-1" } });

    const result = await provisionTenantShareGroup("riverbend", "sa@test.iam.gserviceaccount.com");

    expect(result).toEqual({
      shareGroupEmail: "riverbend@share.boarddrive.com",
      shareGroupId: "gid-1",
    });
    expect(groupsInsert).toHaveBeenCalled();
    expect(groupsPatch).toHaveBeenCalled();
    expect(membersInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        groupKey: "riverbend@share.boarddrive.com",
        requestBody: { email: "sa@test.iam.gserviceaccount.com", role: "MEMBER" },
      })
    );
  });

  it("reuses an existing group on 409", async () => {
    const err = Object.assign(new Error("exists"), { code: 409 });
    groupsInsert.mockRejectedValue(err);
    groupsGet.mockResolvedValue({ data: { id: "gid-existing" } });

    const result = await provisionTenantShareGroup("riverbend", "sa@test.iam.gserviceaccount.com");

    expect(result.shareGroupId).toBe("gid-existing");
    expect(membersInsert).toHaveBeenCalled();
  });

  it("treats duplicate member insert as success", async () => {
    groupsInsert.mockResolvedValue({ data: { id: "gid-1" } });
    membersInsert.mockRejectedValue(Object.assign(new Error("exists"), { code: 409 }));

    await expect(
      provisionTenantShareGroup("riverbend", "sa@test.iam.gserviceaccount.com")
    ).resolves.toBeDefined();
  });

  it("explains a failed member add when group settings could not be patched", async () => {
    groupsInsert.mockResolvedValue({ data: { id: "gid-1" } });
    groupsPatch.mockRejectedValue(new Error("settings denied"));
    membersInsert.mockRejectedValue(Object.assign(new Error("external"), { code: 400 }));

    await expect(
      provisionTenantShareGroup("riverbend", "sa@test.iam.gserviceaccount.com")
    ).rejects.toThrow(/allowExternalMembers/);
  });
});

describe("removeShareGroupMember", () => {
  it("treats 404 as success", async () => {
    membersDelete.mockRejectedValue(Object.assign(new Error("gone"), { code: 404 }));
    await expect(
      removeShareGroupMember("riverbend@share.boarddrive.com", "old@sa.iam.gserviceaccount.com")
    ).resolves.toBeUndefined();
  });
});

describe("deleteTenantShareGroup", () => {
  it("treats 404 as success", async () => {
    vi.stubEnv("DRIVE_SHARE_EMAIL_DOMAIN", "share.boarddrive.com");
    vi.stubEnv("GOOGLE_WORKSPACE_ADMIN_EMAIL", "admin@boarddrive.com");
    groupsDelete.mockRejectedValue(Object.assign(new Error("gone"), { code: 404 }));

    await expect(
      deleteTenantShareGroup("gid-1", "riverbend@share.boarddrive.com")
    ).resolves.toBeUndefined();
  });
});

/**
 * Waiting for a just-added member to read back.
 *
 * The wait is spent here on purpose: this runs when the Connect Google Drive
 * modal opens, minutes before the admin returns from making their Shared
 * Drive. The alternative is spending it at the folder probe, where it is a
 * spinner someone watches — or not spending it, and reporting a sharing
 * problem for a share that was granted correctly.
 *
 * It must never fail provisioning. The member was inserted; an unconfirmed
 * read means we stopped waiting, not that anything is wrong.
 */
describe("provisionTenantShareGroup member propagation", () => {
  beforeEach(() => {
    vi.stubEnv("DRIVE_SHARE_EMAIL_DOMAIN", "share.boarddrive.com");
    groupsInsert.mockResolvedValue({ data: { id: "group-1" } });
  });

  it("confirms the membership before returning", async () => {
    const result = await provisionTenantShareGroup("riverbend", "bd-riverbend@p.iam.gserviceaccount.com");

    expect(result.shareGroupEmail).toBe("riverbend@share.boarddrive.com");
    expect(membersGet).toHaveBeenCalledWith({
      groupKey: "riverbend@share.boarddrive.com",
      memberKey: "bd-riverbend@p.iam.gserviceaccount.com",
    });
  });

  it("still returns the group when the membership never reads back", async () => {
    membersGet.mockRejectedValue(Object.assign(new Error("Not Found"), { code: 404 }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    // Drives the retry sleeps rather than waiting out the real window.
    vi.useFakeTimers();
    try {
      const run = provisionTenantShareGroup(
        "riverbend",
        "bd-riverbend@p.iam.gserviceaccount.com"
      );
      const settled = run.then(
        (v) => ({ ok: true as const, v }),
        (e) => ({ ok: false as const, e })
      );
      await vi.runAllTimersAsync();
      const result = await settled;
      expect(result.ok).toBe(true);
      expect(result.ok && result.v.shareGroupEmail).toBe("riverbend@share.boarddrive.com");
    } finally {
      vi.useRealTimers();
    }

    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

/**
 * "Does this group exist" has three answers, and the third one matters.
 *
 * Callers repair a district's record on `false`. `null` — the Admin SDK
 * refused, or never answered — must NOT read as "gone": recreating there would
 * mint a second address while the first is the one already granted on the
 * district's Shared Drive, and the district would be told to add an address
 * nobody uses.
 */
describe("shareGroupExists", () => {
  it("true when the Directory returns the group", async () => {
    groupsGet.mockResolvedValue({ data: { id: "gid-1" } });
    expect(await shareGroupExists("riverbend@share.boarddrive.com")).toBe(true);
  });

  it("false ONLY on a 404", async () => {
    groupsGet.mockRejectedValue(Object.assign(new Error("Not Found"), { code: 404 }));
    expect(await shareGroupExists("riverbend@share.boarddrive.com")).toBe(false);
  });

  it("null when the Admin SDK refuses — not an answer", async () => {
    groupsGet.mockRejectedValue(Object.assign(new Error("Forbidden"), { code: 403 }));
    expect(await shareGroupExists("riverbend@share.boarddrive.com")).toBe(null);
  });

  it("null on a transport failure with no status at all", async () => {
    groupsGet.mockRejectedValue(new Error("socket hang up"));
    expect(await shareGroupExists("riverbend@share.boarddrive.com")).toBe(null);
  });
});
