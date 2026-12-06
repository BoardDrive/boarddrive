import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Which credential the "is this Drive file ours?" guard resolves under.
 *
 * This is the check that runs before the two DELETE routes trash a file in
 * Drive, and it fails closed — so getting the credential wrong doesn't throw,
 * it silently declines every delete: the database row goes, the Drive file
 * stays, and nothing is logged where an admin would see it. That exact bug is
 * what blocked removing the platform account from a converted district's
 * Shared Drive, because the guard resolved under an account that was no longer
 * a member of it.
 *
 * So the property worth pinning down is narrow and behavioural: the guard
 * resolves under the SAME credential as the delete it guards. The claim lookup
 * that follows is unchanged and covered here only enough to prove it still
 * gates the answer.
 */

const drive = { resolveSharedDriveId: vi.fn() };
vi.mock("./drive", () => ({
  resolveSharedDriveId: (...args: unknown[]) => drive.resolveSharedDriveId(...args),
}));

const creds = { credentialForTenant: vi.fn() };
vi.mock("./drive-credential", () => ({
  credentialForTenant: (...args: unknown[]) => creds.credentialForTenant(...args),
}));

const claims = { getDriveClaim: vi.fn() };
vi.mock("@/lib/db/drive-claims", () => ({
  getDriveClaim: (...args: unknown[]) => claims.getDriveClaim(...args),
}));

const { isDriveFileInTenantScope } = await import("./drive-scope");

const TENANT_CRED = { kind: "tenant" as const, tenantId: "tenant-a" };
const PLATFORM_CRED = { kind: "platform" as const };

beforeEach(() => {
  drive.resolveSharedDriveId.mockReset();
  creds.credentialForTenant.mockReset();
  claims.getDriveClaim.mockReset();
});

describe("isDriveFileInTenantScope", () => {
  it("resolves the file under the tenant's own credential when it has one", async () => {
    // The whole point: a district on its own key must not have its files
    // resolved through the platform account, which may no longer be a member
    // of that district's drive at all.
    creds.credentialForTenant.mockResolvedValue(TENANT_CRED);
    drive.resolveSharedDriveId.mockResolvedValue("drive-1");
    claims.getDriveClaim.mockResolvedValue({ driveId: "drive-1", tenantId: "tenant-a", folderId: null });

    expect(await isDriveFileInTenantScope("file-1", "tenant-a")).toBe(true);
    expect(drive.resolveSharedDriveId).toHaveBeenCalledWith(TENANT_CRED, "file-1");
  });

  it("falls back to the platform credential for a district without its own", async () => {
    // credentialForTenant already encodes that fallback; this just confirms
    // whatever it returns is what the resolution actually runs under.
    creds.credentialForTenant.mockResolvedValue(PLATFORM_CRED);
    drive.resolveSharedDriveId.mockResolvedValue("drive-1");
    claims.getDriveClaim.mockResolvedValue({ driveId: "drive-1", tenantId: "tenant-a", folderId: null });

    expect(await isDriveFileInTenantScope("file-1", "tenant-a")).toBe(true);
    expect(drive.resolveSharedDriveId).toHaveBeenCalledWith(PLATFORM_CRED, "file-1");
  });

  it("refuses a file whose drive is claimed by a different district", async () => {
    creds.credentialForTenant.mockResolvedValue(TENANT_CRED);
    drive.resolveSharedDriveId.mockResolvedValue("drive-1");
    claims.getDriveClaim.mockResolvedValue({ driveId: "drive-1", tenantId: "tenant-b", folderId: null });

    expect(await isDriveFileInTenantScope("file-1", "tenant-a")).toBe(false);
  });

  it("refuses a drive nobody has claimed", async () => {
    // Deliberately not the same question as checkDriveAvailability's — see the
    // docstring on the function itself.
    creds.credentialForTenant.mockResolvedValue(TENANT_CRED);
    drive.resolveSharedDriveId.mockResolvedValue("drive-1");
    claims.getDriveClaim.mockResolvedValue(null);

    expect(await isDriveFileInTenantScope("file-1", "tenant-a")).toBe(false);
  });

  it("refuses a file that resolves to no Shared Drive at all", async () => {
    // A My Drive item, or one this credential cannot see — neither is
    // attributable to a district.
    creds.credentialForTenant.mockResolvedValue(TENANT_CRED);
    drive.resolveSharedDriveId.mockResolvedValue(null);

    expect(await isDriveFileInTenantScope("file-1", "tenant-a")).toBe(false);
    expect(claims.getDriveClaim).not.toHaveBeenCalled();
  });

  it("fails closed when resolution throws", async () => {
    creds.credentialForTenant.mockResolvedValue(TENANT_CRED);
    drive.resolveSharedDriveId.mockRejectedValue(new Error("Drive unreachable"));

    expect(await isDriveFileInTenantScope("file-1", "tenant-a")).toBe(false);
  });

  it("fails closed when the claim lookup throws", async () => {
    creds.credentialForTenant.mockResolvedValue(TENANT_CRED);
    drive.resolveSharedDriveId.mockResolvedValue("drive-1");
    claims.getDriveClaim.mockRejectedValue(new Error("control DB down"));

    expect(await isDriveFileInTenantScope("file-1", "tenant-a")).toBe(false);
  });
});
