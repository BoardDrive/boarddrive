import { attachments, minutesFiles, policyDocuments } from "@/lib/db/schema";
import { getTenantDb } from "@/lib/db/tenant-db";
import { sql } from "drizzle-orm";

/** Soft warning so platform ops notice before a district's scans get large. */
export const HOSTED_STORAGE_WARN_BYTES = 5 * 1024 * 1024 * 1024;
/** Watch line from the v1 plan — still not a hard cap. */
export const HOSTED_STORAGE_WATCH_BYTES = 20 * 1024 * 1024 * 1024;

export type HostedStorageLevel = "ok" | "warn" | "watch";

export function hostedStorageLevel(totalBytes: number): HostedStorageLevel {
  if (totalBytes >= HOSTED_STORAGE_WATCH_BYTES) return "watch";
  if (totalBytes >= HOSTED_STORAGE_WARN_BYTES) return "warn";
  return "ok";
}

export async function hostedStorageBytes(tenantId: string): Promise<{
  attachmentBytes: number;
  minutesBytes: number;
  policyBytes: number;
  totalBytes: number;
}> {
  const db = await getTenantDb(tenantId);
  // One statement, three scalar subqueries: a single round trip to the
  // district's database instead of three in a row (the platform Districts page
  // loads this whenever a district is expanded).
  //
  // Library manuals are hosted unconditionally, so they count here whatever the
  // district's fileWritesTo says. Omitting them understated a Pro district's
  // footprint by the size of their policy manuals, which are the largest single
  // files the product stores.
  const result = await db.execute<{
    attachment_bytes: string | number | null;
    minutes_bytes: string | number | null;
    policy_bytes: string | number | null;
  }>(sql`
    SELECT
      (SELECT coalesce(sum(${attachments.fileSize}), 0) FROM ${attachments}
        WHERE ${attachments.storageKey} IS NOT NULL) AS attachment_bytes,
      (SELECT coalesce(sum(${minutesFiles.fileSize}), 0) FROM ${minutesFiles}
        WHERE ${minutesFiles.storageKey} IS NOT NULL) AS minutes_bytes,
      (SELECT coalesce(sum(${policyDocuments.fileSize}), 0) FROM ${policyDocuments}) AS policy_bytes
  `);
  const row = result.rows[0];
  const attachmentBytes = Number(row?.attachment_bytes ?? 0);
  const minutesBytes = Number(row?.minutes_bytes ?? 0);
  const policyBytes = Number(row?.policy_bytes ?? 0);
  return {
    attachmentBytes,
    minutesBytes,
    policyBytes,
    totalBytes: attachmentBytes + minutesBytes + policyBytes,
  };
}
