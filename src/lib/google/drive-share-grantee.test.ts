import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * What `shareFolderAsUser` actually asks Drive for.
 *
 * The bug this pins: a district on a Workspace share group had its folder
 * granted to `{slug}@share.boarddrive.com` as `type: "user"`. Drive resolves
 * `emailAddress` AS the declared type rather than looking the address up, so a
 * group declared as a user resolves to nothing — and the refusal reads "there
 * is no Google account associated with this email address", which sends
 * whoever is reading it off to check whether the group was ever created.
 *
 * The retry exists for the one address whose kind we genuinely do not know
 * (`DRIVE_SHARE_EMAIL`, configured by an operator). It must fire ONLY on that
 * refusal — every other failure is a real answer and re-asking as the other
 * type would bury it behind a second, identical-looking one.
 */

const permissionsCreate = vi.fn();
vi.mock("@googleapis/drive", () => ({
  drive: () => ({ permissions: { create: permissionsCreate } }),
  auth: { OAuth2: class { setCredentials() {} } },
}));
vi.mock("./credentials", () => ({ getDriveAuthFor: async () => ({}) }));

const { shareFolderAsUser } = await import("./drive");

function apiError(code: number, message: string) {
  return Object.assign(new Error(message), { code });
}

const UNRESOLVED = apiError(
  400,
  "Bad Request. User message: \"Since there is no Google account associated with this " +
    'email address, you must check the "Notify people" box to invite this recipient."'
);

beforeEach(() => {
  permissionsCreate.mockReset();
});

describe("shareFolderAsUser", () => {
  it("grants a share group as a group", async () => {
    permissionsCreate.mockResolvedValue({});
    await shareFolderAsUser("token", "folder-1", "cedar73@share.boarddrive.com", "group");

    expect(permissionsCreate).toHaveBeenCalledTimes(1);
    expect(permissionsCreate.mock.calls[0][0]).toMatchObject({
      fileId: "folder-1",
      supportsAllDrives: true,
      // Never true. Notification is what Drive SUGGESTS for an address it
      // cannot resolve, and it would create a pending invite that grants the
      // service account behind the group nothing at all.
      sendNotificationEmail: false,
      requestBody: {
        type: "group",
        role: "fileOrganizer",
        emailAddress: "cedar73@share.boarddrive.com",
      },
    });
  });

  it("defaults to a user, for the service-account address", async () => {
    permissionsCreate.mockResolvedValue({});
    await shareFolderAsUser("token", "folder-1", "bd-x@p.iam.gserviceaccount.com");
    expect(permissionsCreate.mock.calls[0][0].requestBody.type).toBe("user");
  });

  it("re-asks as a group when Drive says that address is no user", async () => {
    permissionsCreate.mockRejectedValueOnce(UNRESOLVED).mockResolvedValueOnce({});
    await shareFolderAsUser("token", "folder-1", "share@boarddrive.com");

    expect(permissionsCreate).toHaveBeenCalledTimes(2);
    expect(permissionsCreate.mock.calls[1][0].requestBody).toMatchObject({
      type: "group",
      emailAddress: "share@boarddrive.com",
    });
  });

  it("re-asks as a user in the other direction too", async () => {
    permissionsCreate.mockRejectedValueOnce(UNRESOLVED).mockResolvedValueOnce({});
    await shareFolderAsUser("token", "folder-1", "share@boarddrive.com", "group");
    expect(permissionsCreate.mock.calls[1][0].requestBody.type).toBe("user");
  });

  it("throws the retry's own error when the address resolves to neither", async () => {
    permissionsCreate.mockRejectedValue(UNRESOLVED);
    await expect(
      shareFolderAsUser("token", "folder-1", "typo@share.boarddrive.com", "group")
    ).rejects.toThrow(/no Google account associated/);
    expect(permissionsCreate).toHaveBeenCalledTimes(2);
  });

  it("does not retry the populated-folder 403 — the caller has to see it", async () => {
    // isPopulatedFolderError classifies this into "pick a different folder".
    // A second call would return the same 403 and cost the flow a round trip.
    const populated = apiError(403, "has not granted the app write access to the child file");
    permissionsCreate.mockRejectedValue(populated);
    await expect(
      shareFolderAsUser("token", "folder-1", "x@share.boarddrive.com", "group")
    ).rejects.toThrow(populated);
    expect(permissionsCreate).toHaveBeenCalledTimes(1);
  });

  it("does not retry any other failure", async () => {
    permissionsCreate.mockRejectedValue(apiError(403, "The user does not have sufficient permissions"));
    await expect(shareFolderAsUser("token", "folder-1", "x@y.com")).rejects.toThrow();
    expect(permissionsCreate).toHaveBeenCalledTimes(1);
  });
});
