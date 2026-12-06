import { eq } from "drizzle-orm";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import { HOSTED_KEY_SOURCES } from "./hosted-key-columns";

/**
 * Does any row in this district point at this hosted object key?
 *
 * The hosted twin of `driveFileInUse`. The cleanup DELETE on /api/drive/ingest
 * removes an object that was uploaded and then never ingested, and the only
 * thing it can check from the key alone is that the key sits under the item's
 * `incoming/` prefix — which is also where every attachment already on that
 * item lives, since an ingested attachment keeps its `incoming/` key. Without
 * this, anyone who can edit an item could delete the bytes of one of its live
 * attachments (published ones included) through the cleanup route, leaving the
 * row pointing at nothing and no record of the delete.
 *
 * Deliberately ignores `stillClaimed`: a row that names the key, lapsed or
 * not, means this was never an abandoned upload, and the orphan sweep is the
 * only thing that should retire it.
 */
export async function hostedKeyInUse(db: TenantDatabase, storageKey: string): Promise<boolean> {
  const results = await Promise.all(
    HOSTED_KEY_SOURCES.map(({ table, column }) =>
      db.select({ storageKey: column }).from(table).where(eq(column, storageKey)).limit(1)
    )
  );
  return results.some((rows) => rows.length > 0);
}
