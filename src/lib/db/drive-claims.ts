/**
 * Shared Drive → tenant claims (control DB).
 *
 * The Drive service account is platform-wide, so it can see every district's
 * Shared Drive. These helpers are what stop one tenant from configuring its
 * Drive root inside another tenant's drive. See `driveClaims` in
 * `./control-schema.ts` for the full rationale.
 *
 * Claims are keyed on the *Shared Drive* ID, not the root folder ID — pointing
 * at a different folder inside someone else's drive is the same leak.
 */
import { eq } from "drizzle-orm";
import { getControlDb } from "./control";
import { driveClaims, tenants } from "./control-schema";

export interface DriveClaim {
  driveId: string;
  tenantId: string;
  folderId: string | null;
}

/** The claim on a Shared Drive, or null if nobody has claimed it yet. */
export async function getDriveClaim(driveId: string): Promise<DriveClaim | null> {
  const row = await getControlDb().query.driveClaims.findFirst({
    where: eq(driveClaims.driveId, driveId),
  });
  return row
    ? { driveId: row.driveId, tenantId: row.tenantId, folderId: row.folderId }
    : null;
}

export type DriveAvailability =
  | { available: true }
  | { available: false; claimedBy: string | null };

/**
 * Can `tenantId` use this Shared Drive? Unclaimed drives are available (that
 * is what makes this safe to add to an existing deployment), a drive this
 * tenant already claimed is available, and anything else is refused.
 *
 * `claimedBy` is the owning district's name, for the error message. It is only
 * ever shown to a caller who tried to take that drive, and a tenant admin who
 * already has the drive ID isn't learning anything new from the name.
 */
export async function checkDriveAvailability(
  driveId: string,
  tenantId: string
): Promise<DriveAvailability> {
  const claim = await getDriveClaim(driveId);
  if (!claim || claim.tenantId === tenantId) return { available: true };

  const owner = await getControlDb().query.tenants.findFirst({
    where: eq(tenants.id, claim.tenantId),
    columns: { name: true },
  });
  return { available: false, claimedBy: owner?.name ?? null };
}

/**
 * Record (or refresh) a tenant's claim on a Shared Drive. Callers must have
 * already confirmed availability — the composite of check-then-claim is not
 * atomic, but the conflicting-write window is a human-scale setup flow and the
 * primary key still refuses a second tenant's INSERT.
 */
export async function claimDrive(
  driveId: string,
  tenantId: string,
  folderId: string | null
): Promise<void> {
  const now = new Date();
  await getControlDb()
    .insert(driveClaims)
    .values({ driveId, tenantId, folderId })
    .onConflictDoUpdate({
      target: driveClaims.driveId,
      set: { folderId, updatedAt: now },
      // Losing the race must not silently hand the drive to the second writer.
      where: eq(driveClaims.tenantId, tenantId),
    });
}
