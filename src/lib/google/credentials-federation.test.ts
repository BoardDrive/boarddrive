import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Which credential a Google call actually runs under, once federation exists.
 *
 * Two forks meet in ./credentials.ts and they key on deliberately different
 * things:
 *
 *  - **Platform work** forks on this DEPLOYMENT's configuration. Either we can
 *    federate or we hold a key; there is no per-district nuance.
 *  - **District Drive work** forks on what is STORED for that district, not on
 *    whether this deployment could federate. That is what lets the fleet
 *    convert one district at a time — a district still on a key keeps using it
 *    until its IAM binding exists and its record is flipped. Keying this on the
 *    deployment instead would break every unconverted district the moment
 *    federation was switched on.
 *
 * And the rule underneath both: a configured deployment NEVER falls back to a
 * stored key. Silently substituting the credential this work exists to retire
 * would restore the reach it just removed.
 */

const federatedAuth = vi.fn(() => ({ federated: true }));
const platformFederationConfigured = vi.fn(() => false);
const platformServiceAccountEmail = vi.fn(() => "platform@boarddrive-123.iam.gserviceaccount.com");
const getServiceAccountCredential = vi.fn();
const getPlatformSetting = vi.fn();

vi.mock("./federation", () => ({
  federatedAuth,
  platformFederationConfigured,
  platformServiceAccountEmail,
  clearFederationCache: vi.fn(),
}));
vi.mock("./workspace-dwd", () => ({
  federatedWorkspaceAdminAuth: vi.fn(async () => ({ dwd: true })),
  clearWorkspaceDwdCache: vi.fn(),
}));
vi.mock("./tenant-service-account", () => ({ getServiceAccountCredential }));
vi.mock("@/lib/settings", () => ({ getPlatformSetting }));

const { getDriveAuthFor, getServiceAccountAuth, getCloudPlatformAuth, clearAuthCache } =
  await import("./credentials");

const KEY = JSON.stringify({
  type: "service_account",
  project_id: "boarddrive-123",
  private_key: "-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----\n",
  client_email: "district-a@boarddrive-123.iam.gserviceaccount.com",
});

beforeEach(() => {
  vi.clearAllMocks();
  platformFederationConfigured.mockReturnValue(false);
  platformServiceAccountEmail.mockReturnValue("platform@boarddrive-123.iam.gserviceaccount.com");
  getPlatformSetting.mockResolvedValue(KEY);
  clearAuthCache();
});

describe("platform credentials", () => {
  it("federate when the deployment is configured for it", async () => {
    platformFederationConfigured.mockReturnValue(true);
    await getServiceAccountAuth();
    expect(federatedAuth).toHaveBeenCalledWith(
      "platform@boarddrive-123.iam.gserviceaccount.com",
      ["https://www.googleapis.com/auth/drive"]
    );
  });

  it("never read the stored key once federation is configured", async () => {
    // The point of the whole exercise: a federated deployment must not touch
    // platform_settings for credentials, even if a key is still sitting there.
    platformFederationConfigured.mockReturnValue(true);
    await getServiceAccountAuth();
    await getCloudPlatformAuth();
    expect(getPlatformSetting).not.toHaveBeenCalled();
  });

  it("request cloud-platform scope for cloud work and drive scope for Drive", async () => {
    platformFederationConfigured.mockReturnValue(true);
    await getCloudPlatformAuth();
    expect(federatedAuth).toHaveBeenCalledWith(expect.any(String), [
      "https://www.googleapis.com/auth/cloud-platform",
    ]);
  });

  it("fall back to the stored key when federation is not configured", async () => {
    const auth = await getServiceAccountAuth();
    expect(federatedAuth).not.toHaveBeenCalled();
    expect(auth).not.toBeNull();
  });

  it("are absent when there is neither federation nor a key", async () => {
    getPlatformSetting.mockResolvedValue(null);
    expect(await getServiceAccountAuth()).toBeNull();
    expect(await getCloudPlatformAuth()).toBeNull();
  });
});

describe("district Drive credentials", () => {
  it("federate for a district recorded as federated", async () => {
    getServiceAccountCredential.mockResolvedValue({
      mode: "federated",
      clientEmail: "bd-willow@boarddrive-123.iam.gserviceaccount.com",
    });
    await getDriveAuthFor({ kind: "tenant", tenantId: "tenant-1" });
    expect(federatedAuth).toHaveBeenCalledWith(
      "bd-willow@boarddrive-123.iam.gserviceaccount.com",
      ["https://www.googleapis.com/auth/drive"]
    );
  });

  it("use the stored key for a district still on one, even where federation is available", async () => {
    // The conversion is per district. A district whose IAM binding does not
    // exist yet would fail every Drive call if this keyed on the deployment.
    platformFederationConfigured.mockReturnValue(true);
    getServiceAccountCredential.mockResolvedValue({
      mode: "key",
      clientEmail: "district-a@boarddrive-123.iam.gserviceaccount.com",
      keyJson: KEY,
    });
    const auth = await getDriveAuthFor({ kind: "tenant", tenantId: "tenant-1" });
    expect(federatedAuth).not.toHaveBeenCalled();
    expect(auth).not.toBeNull();
  });

  it("throw rather than reach for the platform account when a district has nothing", async () => {
    getServiceAccountCredential.mockResolvedValue(null);
    await expect(getDriveAuthFor({ kind: "tenant", tenantId: "tenant-1" })).rejects.toThrow(
      /no Drive service account/
    );
    expect(federatedAuth).not.toHaveBeenCalled();
  });

  it("reuse one client per district on the key path", async () => {
    getServiceAccountCredential.mockResolvedValue({
      mode: "key",
      clientEmail: "district-a@boarddrive-123.iam.gserviceaccount.com",
      keyJson: KEY,
    });
    const first = await getDriveAuthFor({ kind: "tenant", tenantId: "tenant-1" });
    const second = await getDriveAuthFor({ kind: "tenant", tenantId: "tenant-1" });
    expect(first).toBe(second);
  });

  it("rebuild the client when a district's key changes", async () => {
    // The cache compares key material precisely so a rotation takes effect
    // without a restart.
    getServiceAccountCredential.mockResolvedValueOnce({
      mode: "key",
      clientEmail: "district-a@boarddrive-123.iam.gserviceaccount.com",
      keyJson: KEY,
    });
    const first = await getDriveAuthFor({ kind: "tenant", tenantId: "tenant-1" });
    getServiceAccountCredential.mockResolvedValueOnce({
      mode: "key",
      clientEmail: "district-a@boarddrive-123.iam.gserviceaccount.com",
      keyJson: KEY.replace("MIIE", "MIIF"),
    });
    const second = await getDriveAuthFor({ kind: "tenant", tenantId: "tenant-1" });
    expect(first).not.toBe(second);
  });

  it("send platform-credential work down the platform fork", async () => {
    platformFederationConfigured.mockReturnValue(true);
    await getDriveAuthFor({ kind: "platform" });
    expect(getServiceAccountCredential).not.toHaveBeenCalled();
    expect(federatedAuth).toHaveBeenCalledWith(
      "platform@boarddrive-123.iam.gserviceaccount.com",
      ["https://www.googleapis.com/auth/drive"]
    );
  });
});
