import { describe, expect, it } from "vitest";
import { scanSharedWithCredential } from "./drive";
import { PLATFORM_DRIVE } from "./drive-credential";

/**
 * The scan answers "what has been shared with this credential", which is a
 * safe question to ask of a district's own service account and a dangerous one
 * to ask of the shared platform account.
 *
 * The platform account is a member of EVERY district's Shared Drive — that is
 * the whole reason per-district accounts exist to retire it. Scanning on it
 * would answer one district's setup screen with every other district's drives,
 * by name, to whoever happened to be running setup.
 *
 * `GET /api/admin/drive/setup/scan` refuses that credential before calling in,
 * and falls the client back to the Picker (which reports only what the admin
 * personally opened, so it has no such property). This test guards the second
 * line: the refusal lives in the function too, so a future caller that forgets
 * the route's check fails loudly instead of quietly enumerating the fleet.
 *
 * It throws rather than returning empty deliberately — an empty list reads as
 * "nothing shared yet", which would send an admin back to Drive to redo a
 * share that was never the problem.
 */
describe("scanSharedWithCredential", () => {
  it("refuses the shared platform credential", async () => {
    await expect(scanSharedWithCredential(PLATFORM_DRIVE)).rejects.toThrow(/platform credential/i);
  });

  it("refuses it before making any Drive call", async () => {
    // No Google credentials are configured in this suite, so a credential that
    // got as far as the network would fail with DriveNotConfiguredError. The
    // refusal naming the platform credential is what proves the gate runs
    // first — the check cannot be reordered below getDriveClient without this
    // failing.
    await expect(scanSharedWithCredential(PLATFORM_DRIVE)).rejects.toThrow(
      /refuses the platform credential/i
    );
  });
});
