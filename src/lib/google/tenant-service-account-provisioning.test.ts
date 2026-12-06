import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Automatic per-district Drive service accounts, minted at tenant-creation
 * time instead of a platform admin pasting a key by hand.
 *
 * accountIdFor's edge cases matter because GCP's account-id rule is rigid
 * (6-30 chars, [a-z]([-a-z0-9]*[a-z0-9])) and tenant slugs are not bounded to
 * fit it — a slug at the 50-char max or the 2-char min must still produce a
 * legal id, not a 400 that silently drops this district onto the shared
 * platform account with no explanation.
 *
 * provisionTenantServiceAccount's own tests focus on the two failure shapes
 * that are easy to get backwards: a 409 on create (reuse the account, don't
 * give up) versus any other failure (propagate it — the caller decides
 * whether that's fatal, this function must not swallow it).
 *
 * deleteTenantServiceAccount's tests focus on the mirror-image distinction:
 * a 404 on delete (already gone — success, not a failure to report) versus
 * anything else (propagate it, so a caller like the platform admin's
 * explicit "Remove" action can refuse to clear its own DB reference to an
 * account that might still exist in GCP).
 */

const PLATFORM_KEY = JSON.stringify({
  type: "service_account",
  project_id: "boarddrive-platform",
  client_email: "platform@boarddrive-platform.iam.gserviceaccount.com",
});

const serviceAccountsCreate = vi.fn();
const serviceAccountsDelete = vi.fn();
const keysCreate = vi.fn();
const setServiceAccount = vi.fn();
const getPlatformSetting = vi.fn();
const getServiceAccountInfo = vi.fn();

vi.mock("@googleapis/iam", () => ({
  iam: () => ({
    projects: {
      serviceAccounts: {
        create: serviceAccountsCreate,
        delete: serviceAccountsDelete,
        keys: { create: keysCreate },
      },
    },
  }),
}));
vi.mock("./credentials", () => ({ getCloudPlatformAuth: async () => ({}) }));
vi.mock("@/lib/settings", () => ({ getPlatformSetting: (...args: unknown[]) => getPlatformSetting(...args) }));
vi.mock("./tenant-service-account", () => ({
  setServiceAccount: (...args: unknown[]) => setServiceAccount(...args),
  setShareGroupMetadata: vi.fn(),
  getServiceAccountInfo: (...args: unknown[]) => getServiceAccountInfo(...args),
  getServiceAccountInstallId: vi.fn().mockResolvedValue("install-1"),
  getShareGroupMetadata: vi.fn().mockResolvedValue({ shareGroupEmail: null, shareGroupId: null }),
}));
vi.mock("./workspace-groups", () => ({
  provisionTenantShareGroup: vi.fn(),
  deleteTenantShareGroup: vi.fn(),
  workspaceGroupsConfigured: vi.fn().mockResolvedValue(false),
}));

const { accountIdFor, provisionTenantServiceAccount, deleteTenantServiceAccount } = await import(
  "./tenant-service-account-provisioning"
);

function apiError(code: number) {
  return Object.assign(new Error(`HTTP ${code}`), { code });
}

// The retry path sleeps between attempts. Real timers would make those two
// tests take ~20 seconds of wall clock to assert something that has nothing to
// do with elapsed time, so they drive the clock instead — see withFakeTimers.
async function withFakeTimers<T>(run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    const p = run();
    // Attached before advancing so a rejection can never surface as an
    // unhandled promise between the two statements.
    const settled = p.then(
      (v) => ({ ok: true as const, v }),
      (e) => ({ ok: false as const, e })
    );
    await vi.runAllTimersAsync();
    const r = await settled;
    if (!r.ok) throw r.e;
    return r.v;
  } finally {
    vi.useRealTimers();
  }
}

beforeEach(() => {
  vi.useRealTimers();
  serviceAccountsCreate.mockReset();
  serviceAccountsDelete.mockReset();
  keysCreate.mockReset();
  setServiceAccount.mockReset();
  getPlatformSetting.mockReset();
  getServiceAccountInfo.mockReset();
  getPlatformSetting.mockResolvedValue(PLATFORM_KEY);
  setServiceAccount.mockResolvedValue({
    info: {
      clientEmail: "district-a@boarddrive-platform.iam.gserviceaccount.com",
      addedAt: "now",
      verifiedAt: null,
      shareGroupEmail: null,
      shareGroupId: null,
    },
    installId: "install-1",
  });
  getServiceAccountInfo.mockResolvedValue({
    clientEmail: "district-a@boarddrive-platform.iam.gserviceaccount.com",
    addedAt: "now",
    verifiedAt: null,
    shareGroupEmail: null,
    shareGroupId: null,
  });
});

describe("accountIdFor", () => {
  it("prefixes the slug and stays within GCP's bounds", () => {
    expect(accountIdFor("willow-creek")).toBe("bd-willow-creek");
  });

  it("pads a slug too short to meet the 6-character minimum", () => {
    const id = accountIdFor("ab");
    expect(id.length).toBeGreaterThanOrEqual(6);
    expect(id.startsWith("bd-ab")).toBe(true);
  });

  it("truncates a slug at the 50-char max down to GCP's 30-char limit", () => {
    const longSlug = "a".repeat(50);
    const id = accountIdFor(longSlug);
    expect(id.length).toBeLessThanOrEqual(30);
    expect(id.startsWith("bd-")).toBe(true);
  });

  it("never ends in a hyphen — GCP's id pattern requires ending in a letter or digit", () => {
    // A 30-char truncation of "bd-" + 27 a's followed by more a's lands
    // mid-word here, but pick a slug where the cut falls exactly on a
    // hyphen to exercise the trim.
    const slug = "a".repeat(27) + "-" + "b".repeat(10);
    const id = accountIdFor(slug);
    expect(id.endsWith("-")).toBe(false);
  });
});

describe("provisionTenantServiceAccount", () => {
  it("creates the account, mints a key, and stores it via setServiceAccount", async () => {
    serviceAccountsCreate.mockResolvedValue({
      data: { email: "bd-willow-creek@boarddrive-platform.iam.gserviceaccount.com" },
    });
    const keyJson = JSON.stringify({ type: "service_account", client_email: "bd-willow-creek@..." });
    keysCreate.mockResolvedValue({
      data: { privateKeyData: Buffer.from(keyJson, "utf8").toString("base64") },
    });

    const result = await provisionTenantServiceAccount("tenant-1", "willow-creek");

    expect(serviceAccountsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "projects/boarddrive-platform",
        requestBody: expect.objectContaining({ accountId: "bd-willow-creek" }),
      })
    );
    expect(setServiceAccount).toHaveBeenCalledWith("tenant-1", keyJson);
    expect(result.clientEmail).toBe("district-a@boarddrive-platform.iam.gserviceaccount.com");
  });

  it("reuses the account on a 409 (account id already exists) instead of failing", async () => {
    serviceAccountsCreate.mockRejectedValue(apiError(409));
    keysCreate.mockResolvedValue({
      data: { privateKeyData: Buffer.from("{}", "utf8").toString("base64") },
    });

    await provisionTenantServiceAccount("tenant-1", "willow-creek");

    expect(keysCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "projects/boarddrive-platform/serviceAccounts/bd-willow-creek@boarddrive-platform.iam.gserviceaccount.com",
      })
    );
  });

  it("propagates a non-409 failure rather than swallowing it", async () => {
    serviceAccountsCreate.mockRejectedValue(apiError(403));

    await expect(provisionTenantServiceAccount("tenant-1", "willow-creek")).rejects.toThrow();
    expect(keysCreate).not.toHaveBeenCalled();
  });

  it("retries key creation through IAM's propagation delay after creating the account", async () => {
    // The reported failure: serviceAccounts.create succeeded, and the very next
    // keys.create 404'd with "Service account ... does not exist" for an account
    // that did. Districts landed with an account and no key, silently back on
    // the shared platform account, because the caller logs and continues.
    serviceAccountsCreate.mockResolvedValue({
      data: { email: "bd-example2@boarddrive-platform.iam.gserviceaccount.com" },
    });
    keysCreate
      .mockRejectedValueOnce(apiError(404))
      .mockRejectedValueOnce(apiError(404))
      .mockResolvedValue({
        data: { privateKeyData: Buffer.from("{}", "utf8").toString("base64") },
      });

    await withFakeTimers(() => provisionTenantServiceAccount("tenant-1", "example2"));

    expect(keysCreate).toHaveBeenCalledTimes(3);
    expect(setServiceAccount).toHaveBeenCalled();
  });

  it("gives up on a 404 that never clears, rather than retrying forever", async () => {
    serviceAccountsCreate.mockResolvedValue({
      data: { email: "bd-example2@boarddrive-platform.iam.gserviceaccount.com" },
    });
    keysCreate.mockRejectedValue(apiError(404));

    await expect(
      withFakeTimers(() => provisionTenantServiceAccount("tenant-1", "example2"))
    ).rejects.toThrow();
    expect(setServiceAccount).not.toHaveBeenCalled();
  });

  it("does not retry a non-404 from key creation — only propagation looks like a 404 here", async () => {
    // A 403 means the platform account lacks Service Account Key Admin. No
    // amount of waiting fixes that, and retrying would just make provisioning
    // hang before reporting the same thing.
    serviceAccountsCreate.mockResolvedValue({
      data: { email: "bd-example2@boarddrive-platform.iam.gserviceaccount.com" },
    });
    keysCreate.mockRejectedValue(apiError(403));

    await expect(provisionTenantServiceAccount("tenant-1", "example2")).rejects.toThrow();
    expect(keysCreate).toHaveBeenCalledTimes(1);
  });

  it("throws when there is no GCP project to provision into", async () => {
    // No platform key AND no gcpProjectId. Either one names the project a
    // district's account is created in, so with neither there is nowhere to
    // create it — and nothing should be attempted.
    getPlatformSetting.mockResolvedValue(null);

    await expect(provisionTenantServiceAccount("tenant-1", "willow-creek")).rejects.toThrow(
      /No GCP project configured/
    );
    expect(serviceAccountsCreate).not.toHaveBeenCalled();
  });
});

describe("deleteTenantServiceAccount", () => {
  it("does nothing when the tenant has no dedicated account on record", async () => {
    getServiceAccountInfo.mockResolvedValue(null);

    await deleteTenantServiceAccount("tenant-1");

    expect(serviceAccountsDelete).not.toHaveBeenCalled();
  });

  it("deletes the account by its stored email", async () => {
    getServiceAccountInfo.mockResolvedValue({
      clientEmail: "district-a@boarddrive-platform.iam.gserviceaccount.com",
      addedAt: "now",
      verifiedAt: "now",
      shareGroupEmail: null,
      shareGroupId: null,
    });
    serviceAccountsDelete.mockResolvedValue({});

    await deleteTenantServiceAccount("tenant-1");

    expect(serviceAccountsDelete).toHaveBeenCalledWith({
      name: "projects/-/serviceAccounts/district-a@boarddrive-platform.iam.gserviceaccount.com",
    });
  });

  it("treats a 404 (already gone) as success, not a failure", async () => {
    getServiceAccountInfo.mockResolvedValue({
      clientEmail: "district-a@boarddrive-platform.iam.gserviceaccount.com",
      addedAt: "now",
      verifiedAt: "now",
      shareGroupEmail: null,
      shareGroupId: null,
    });
    serviceAccountsDelete.mockRejectedValue(apiError(404));

    await expect(deleteTenantServiceAccount("tenant-1")).resolves.toBeUndefined();
  });

  it("propagates a non-404 failure — the caller decides whether to clear its DB reference", async () => {
    getServiceAccountInfo.mockResolvedValue({
      clientEmail: "district-a@boarddrive-platform.iam.gserviceaccount.com",
      addedAt: "now",
      verifiedAt: "now",
      shareGroupEmail: null,
      shareGroupId: null,
    });
    serviceAccountsDelete.mockRejectedValue(apiError(403));

    await expect(deleteTenantServiceAccount("tenant-1")).rejects.toThrow();
  });
});
