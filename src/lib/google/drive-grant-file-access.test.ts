import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `grantFileAccessAsUser`'s user↔group retry must not replace the reason.
 *
 * The retry exists for one case: an address of unknown kind that Drive
 * refuses with "no Google account associated" because it was sent as the
 * wrong type. When the address really has no Google account, the retry with
 * the other type fails too, with Drive's "emailAddress is invalid or not
 * applicable for the given permission type". Throwing THAT error hid the
 * actual cause from the log and the caller (BOARDDRIVE-APP-K). The original
 * refusal is the one that says what is wrong.
 */

const create = vi.fn();

vi.mock("@googleapis/drive", () => ({
  drive: () => ({ permissions: { create } }),
  auth: {
    OAuth2: class {
      setCredentials() {}
    },
  },
}));
vi.mock("./credentials", () => ({ getDriveAuthFor: async () => ({}) }));

const { grantFileAccessAsUser } = await import("./drive");

function apiError(code: number, message: string) {
  return Object.assign(new Error(message), { code });
}

const NO_ACCOUNT = apiError(
  400,
  "Bad Request. User message: \"You are trying to invite someone@example.org. Since there is no Google account associated with this email address, you must check the 'Notify people' box to invite this recipient.\""
);
const WRONG_TYPE = apiError(
  400,
  "The specified emailAddress is invalid or not applicable for the given permission type."
);

describe("grantFileAccessAsUser", () => {
  beforeEach(() => create.mockReset());

  it("retries with the other grantee type on an unknown-recipient refusal", async () => {
    create.mockRejectedValueOnce(NO_ACCOUNT).mockResolvedValueOnce({});
    await grantFileAccessAsUser("token", "file-1", "someone@example.org", "reader", "user");
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0].requestBody.type).toBe("group");
  });

  it("throws the original refusal when the retry fails too", async () => {
    create.mockRejectedValueOnce(NO_ACCOUNT).mockRejectedValueOnce(WRONG_TYPE);
    await expect(
      grantFileAccessAsUser("token", "file-1", "someone@example.org", "writer")
    ).rejects.toBe(NO_ACCOUNT);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("does not retry other errors", async () => {
    const other = apiError(403, "The user does not have sufficient permissions for this file.");
    create.mockRejectedValueOnce(other);
    await expect(
      grantFileAccessAsUser("token", "file-1", "someone@example.org", "writer")
    ).rejects.toBe(other);
    expect(create).toHaveBeenCalledTimes(1);
  });
});
