import { describe, expect, it, vi } from "vitest";

/**
 * Telling the two `shareFolderAsUser` 403s apart.
 *
 * Both are 403, and they ask an admin to do opposite things: a populated
 * folder needs a DIFFERENT folder, while a folder the admin has no rights on
 * needs someone else to grant the share by hand. Getting this wrong is silent
 * — the flow continues and fails two steps later with the other case's advice
 * — so the classifier is pinned to Drive's real wording here rather than left
 * to be re-derived from a stack trace.
 *
 * Everything that is NOT the populated-folder case must fall through to the
 * manual-share path, which is where this flow led before the check existed.
 * That makes false negatives cheap and false positives expensive, and the
 * cases below are ordered to say so.
 */

vi.mock("@googleapis/drive", () => ({
  drive: () => ({}),
  auth: { OAuth2: class {} },
}));
vi.mock("./credentials", () => ({ getDriveAuthFor: async () => ({}) }));

const { isPopulatedFolderError, isUnknownRecipientError } = await import("./drive");

/** googleapis puts the HTTP status on `code` and the text on `message`. */
function apiError(code: number, message: string) {
  return Object.assign(new Error(message), { code });
}

describe("isPopulatedFolderError", () => {
  it("matches Drive's child-file refusal", () => {
    expect(
      isPopulatedFolderError(
        apiError(
          403,
          "The user has not granted the app 123 write access to the child file 1a2b3c, " +
            "which would be affected by the operation on the parent."
        )
      )
    ).toBe(true);
  });

  it("reads the status and message off a gaxios response shape too", () => {
    const e = {
      response: {
        status: 403,
        data: { error: { message: "has not granted the app write access to the child file" } },
      },
    };
    expect(isPopulatedFolderError(e)).toBe(true);
  });

  it("does NOT match the admin-lacks-permission 403", () => {
    // The other 403 on this path. Matching it would tell an admin to make a new
    // folder when the folder was fine and their own Drive role was the problem.
    expect(
      isPopulatedFolderError(
        apiError(403, "The user does not have sufficient permissions for this file.")
      )
    ).toBe(false);
  });

  it("does not match other statuses, whatever they say", () => {
    expect(isPopulatedFolderError(apiError(404, "File not found: child file"))).toBe(false);
    expect(isPopulatedFolderError(apiError(500, "Internal error"))).toBe(false);
  });

  it("survives errors with no message and non-error junk", () => {
    expect(isPopulatedFolderError(apiError(403, ""))).toBe(false);
    expect(isPopulatedFolderError(null)).toBe(false);
    expect(isPopulatedFolderError(undefined)).toBe(false);
    expect(isPopulatedFolderError("403")).toBe(false);
  });
});

/**
 * Telling "Drive cannot resolve that address" apart from everything else.
 *
 * This is the 400 a Workspace share group produced for every district on one:
 * the address was right and the `type` was not, and Drive reports a type
 * mismatch as a missing Google account. Its suggested remedy — check "Notify
 * people" — is the one thing that must NOT follow from matching it, so the
 * classifier exists to drive the type retry and nothing else.
 */
describe("isUnknownRecipientError", () => {
  it("matches Drive's unresolvable-recipient 400", () => {
    expect(
      isUnknownRecipientError(
        apiError(
          400,
          'Bad Request. User message: "You are trying to invite ' +
            "cedar73@share.boarddrive.com. Since there is no Google account associated " +
            'with this email address, you must check the "Notify people" box to invite this recipient."'
        )
      )
    ).toBe(true);
  });

  it("reads the gaxios response shape too", () => {
    expect(
      isUnknownRecipientError({
        response: {
          status: 400,
          data: {
            error: { message: "there is no Google account associated with this email address" },
          },
        },
      })
    ).toBe(true);
  });

  it("does not match other 400s on this path", () => {
    // A retry with the other grantee type is wasted on these, and matching
    // them would hide the real message behind a second identical failure.
    expect(isUnknownRecipientError(apiError(400, "Invalid permission role"))).toBe(false);
    expect(isUnknownRecipientError(apiError(400, "The file id is invalid"))).toBe(false);
  });

  it("does not match other statuses, whatever they say", () => {
    expect(
      isUnknownRecipientError(apiError(403, "no Google account associated with this email address"))
    ).toBe(false);
    expect(isUnknownRecipientError(apiError(404, "File not found"))).toBe(false);
  });

  it("survives errors with no message and non-error junk", () => {
    expect(isUnknownRecipientError(apiError(400, ""))).toBe(false);
    expect(isUnknownRecipientError(null)).toBe(false);
    expect(isUnknownRecipientError("400")).toBe(false);
  });
});
