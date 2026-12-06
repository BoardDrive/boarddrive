import { eq } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import type { Role } from "@/lib/types";

/** Roles that may be offered a Call me tile; mirrors the dashboard's check. */
const CALL_ROLES: Role[] = ["SUPERUSER", "ADMIN", "BOARD_PRESIDENT", "BOARD_MEMBER"];

/**
 * The caller's number on file, read while the page renders so the Call me
 * dialog opens with it filled in instead of fetching it after it opens.
 *
 * `undefined` means "not known" (not eligible, or the lookup failed) and tells
 * the dialog to fetch it; `null` means known to be empty.
 */
export async function loadCallPhone(
  user: { id: string; role: Role } | null
): Promise<string | null | undefined> {
  if (!user || !CALL_ROLES.includes(user.role)) return undefined;
  try {
    const db = await getTenantDb();
    const row = await db.query.users.findFirst({
      where: eq(users.id, user.id),
      columns: { phone: true },
    });
    return row?.phone ?? null;
  } catch (err) {
    console.error("[call-phone] lookup failed:", err);
    return undefined;
  }
}
