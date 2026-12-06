import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * The setup-time credential, and the invariant that keeps Drive setup from
 * deadlocking.
 *
 * A district set up on its own service account from day one has a Shared Drive
 * the platform account was never added to. Its setup runs in this order:
 *
 *   1. paste the key   — stored, unverified
 *   2. set the root folder — probed by PUT /api/settings
 *   3. save and verify — writes a probe file, stamps verifiedAt
 *
 * Step 3 refuses to run until step 2 has stored a folder, so step 2 cannot be
 * allowed to depend on step 3 having happened. `credentialForTenant` gates on
 * verified, so using it at step 2 made the probe run as the platform account —
 * which is not a member of that drive — while the resulting error named
 * `driveShareEmailFor`'s answer, the district's OWN account, already a member.
 * Following the instruction exactly could not fix it.
 *
 * So the property under test is the pairing, not either function alone: the
 * credential that PROBES and the address the failure NAMES must key on the
 * same thing. Both key on presence of a stored key.
 */

const store = { getServiceAccountInfo: vi.fn() };
vi.mock("./tenant-service-account", () => ({
  getServiceAccountInfo: (...args: unknown[]) => store.getServiceAccountInfo(...args),
  isUsable: (info: { verifiedAt?: string | null } | null) => !!info && !!info.verifiedAt,
}));

vi.mock("@/lib/settings", () => ({ getPlatformSetting: vi.fn() }));

const {
  setupCredentialForTenant,
  credentialForTenant,
  driveShareEmailFor,
  driveShareGranteeFor,
  DRIVE_SHARE_EMAIL,
} = await import("./drive-credential");

const STORED_UNVERIFIED = {
  clientEmail: "bd-exampledistrict@boarddrive-com.iam.gserviceaccount.com",
  addedAt: "2026-08-10T00:00:00.000Z",
  verifiedAt: null,
  shareGroupEmail: null,
  shareGroupId: null,
};
const STORED_WITH_GROUP = {
  ...STORED_UNVERIFIED,
  shareGroupEmail: "exampledistrict@share.boarddrive.com",
  shareGroupId: "group-id",
};
const STORED_VERIFIED = { ...STORED_UNVERIFIED, verifiedAt: "2026-08-10T01:00:00.000Z" };

beforeEach(() => {
  store.getServiceAccountInfo.mockReset();
});

describe("setupCredentialForTenant", () => {
  it("uses a district's own key while it is still unverified", async () => {
    // The whole point. This is the state ExampleDistrict was stuck in.
    store.getServiceAccountInfo.mockResolvedValue(STORED_UNVERIFIED);
    expect(await setupCredentialForTenant("tenant-a")).toEqual({
      kind: "tenant",
      tenantId: "tenant-a",
    });
  });

  it("uses a district's own key once verified", async () => {
    store.getServiceAccountInfo.mockResolvedValue(STORED_VERIFIED);
    expect(await setupCredentialForTenant("tenant-a")).toEqual({
      kind: "tenant",
      tenantId: "tenant-a",
    });
  });

  it("falls back to the platform account for a district with no key at all", async () => {
    store.getServiceAccountInfo.mockResolvedValue(null);
    expect(await setupCredentialForTenant("tenant-a")).toEqual({ kind: "platform" });
  });

  it("falls back to the platform account with no tenant context", async () => {
    expect(await setupCredentialForTenant(null)).toEqual({ kind: "platform" });
    expect(store.getServiceAccountInfo).not.toHaveBeenCalled();
  });
});

describe("the probe and the address it names agree", () => {
  // Stated as a property over every state a district can be in, because the
  // bug was not a wrong value anywhere — each function was self-consistent —
  // but a DISAGREEMENT between two of them at one particular state.
  const states = [
    { name: "no key", info: null, expectTenant: false },
    { name: "key stored, unverified", info: STORED_UNVERIFIED, expectTenant: true },
    { name: "key stored and verified", info: STORED_VERIFIED, expectTenant: true },
  ];

  for (const { name, info, expectTenant } of states) {
    it(`agree when: ${name}`, async () => {
      store.getServiceAccountInfo.mockResolvedValue(info);
      const cred = await setupCredentialForTenant("tenant-a");
      const email = await driveShareEmailFor("tenant-a");

      expect(cred.kind === "tenant").toBe(expectTenant);
      // The address named is the one whose credential did the probing.
      expect(email).toBe(
        expectTenant
          ? (info as typeof STORED_WITH_GROUP | null)?.shareGroupEmail ??
              STORED_UNVERIFIED.clientEmail
          : DRIVE_SHARE_EMAIL
      );
    });
  }

  it("prefers share group email over service account client email", async () => {
    store.getServiceAccountInfo.mockResolvedValue(STORED_WITH_GROUP);
    expect(await driveShareEmailFor("tenant-a")).toBe("exampledistrict@share.boarddrive.com");
  });

  it("credentialForTenant still gates traffic on verified — that part was right", async () => {
    // Setup probes with a stored key; live Drive traffic waits for a proven
    // one. The two answers differing at this state is the intended design,
    // and is why setup needed its own resolver rather than a loosened
    // credentialForTenant.
    store.getServiceAccountInfo.mockResolvedValue(STORED_UNVERIFIED);
    expect(await credentialForTenant("tenant-a")).toEqual({ kind: "platform" });
    expect(await setupCredentialForTenant("tenant-a")).toEqual({
      kind: "tenant",
      tenantId: "tenant-a",
    });
  });
});

/**
 * The address alone is not enough to grant with.
 *
 * Drive resolves a permission's `emailAddress` as the `type` it is given, so
 * the caller that GRANTS has to know which record answered — a share group or
 * a service account — where the callers that only PRINT the address do not.
 * A group handed to Drive as a user resolves to nothing, and Drive says so as
 * "there is no Google account associated with this email address", which reads
 * like a group that was never created.
 */
describe("driveShareGranteeFor", () => {
  it("calls a Workspace share group a group", async () => {
    store.getServiceAccountInfo.mockResolvedValue(STORED_WITH_GROUP);
    expect(await driveShareGranteeFor("tenant-a")).toEqual({
      email: "exampledistrict@share.boarddrive.com",
      type: "group",
    });
  });

  it("calls a service account a user", async () => {
    store.getServiceAccountInfo.mockResolvedValue(STORED_UNVERIFIED);
    expect(await driveShareGranteeFor("tenant-a")).toEqual({
      email: STORED_UNVERIFIED.clientEmail,
      type: "user",
    });
  });

  it("leaves the env fallback as a user — its kind is not ours to know", async () => {
    // Whatever an operator pointed DRIVE_SHARE_EMAIL at. shareFolderAsUser
    // retries as a group if Drive says otherwise.
    store.getServiceAccountInfo.mockResolvedValue(null);
    expect(await driveShareGranteeFor("tenant-a")).toEqual({
      email: DRIVE_SHARE_EMAIL,
      type: "user",
    });
    expect(await driveShareGranteeFor(null)).toEqual({ email: DRIVE_SHARE_EMAIL, type: "user" });
  });

  it("agrees with driveShareEmailFor on the address in every state", async () => {
    for (const info of [null, STORED_UNVERIFIED, STORED_WITH_GROUP, STORED_VERIFIED]) {
      store.getServiceAccountInfo.mockResolvedValue(info);
      const grantee = await driveShareGranteeFor("tenant-a");
      expect(grantee.email).toBe(await driveShareEmailFor("tenant-a"));
    }
  });
});
