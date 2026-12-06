/**
 * Writes tenant settings AND the record of what changed, in one transaction.
 *
 * Every writer that changes a district's settings on someone's behalf should go
 * through `writeTenantSettings` rather than upserting into `settings` itself,
 * so the question "who changed this, from what, and when" has one place to be
 * answered. Today that is the Settings page (`PUT /api/settings`) and the Pro
 * upgrade (`enableProUpgradeTools`). Writers that store state rather than a
 * choice (the settings-review stamp, the intake token, reward participants)
 * are deliberately not audited.
 *
 * The audit insert is inside the transaction, not best-effort like
 * `recordDisclosure`: a disclosure row is logged around a user's upload, where
 * failing the upload for a logging fault would be worse than losing the row.
 * Here the action is a rare admin save that can simply be retried, and a
 * change with no record is the failure this table exists to prevent.
 */
import { inArray, sql } from "drizzle-orm";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import { settings, settingsAudit } from "@/lib/db/schema";
import {
  buildAuditRows,
  diffSettings,
  type SettingsActor,
  type SettingsAuditSource,
} from "@/lib/settings-audit";

/**
 * Upsert `entries` into the district's settings and record every key whose
 * value actually changed.
 *
 * Concurrency: the stored values are read inside the transaction but not
 * locked (a key with no row has nothing to lock), so two overlapping saves of
 * the SAME key can both record the same "old" value. The stored value is still
 * whichever write landed last, and each save still gets a row.
 */
export async function writeTenantSettings(
  db: TenantDatabase,
  entries: ReadonlyArray<readonly [string, string]>,
  actor: SettingsActor,
  source: SettingsAuditSource,
  now: Date = new Date(),
): Promise<{ changed: string[] }> {
  if (entries.length === 0) return { changed: [] };

  return db.transaction(async (tx) => {
    const keys = [...new Set(entries.map(([key]) => key))];
    const rows = await tx
      .select({ key: settings.key, value: settings.value })
      .from(settings)
      .where(inArray(settings.key, keys));
    const stored = new Map(rows.map((r) => [r.key, r.value] as const));

    const changes = diffSettings(stored, entries);

    // One statement for the whole batch, as before: `key` is unique, so each
    // row is inserted or overwritten in place, and a failure leaves nothing
    // half-applied. Unchanged keys are still stamped `updatedAt`, which keeps
    // that column meaning "last saved"; the audit table is what says "changed".
    await tx
      .insert(settings)
      .values(entries.map(([key, value]) => ({ key, value, updatedAt: now })))
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: sql`excluded.value`, updatedAt: now },
      });

    if (changes.length > 0) {
      await tx.insert(settingsAudit).values(
        buildAuditRows(changes, actor, source).map((row) => ({ ...row, createdAt: now })),
      );
    }
    return { changed: changes.map((c) => c.key) };
  });
}
