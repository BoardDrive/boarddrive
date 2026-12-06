import { NextResponse } from "next/server";
import { isNotNull } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { attachments, minutesFiles } from "@/lib/db/schema";
import { getTenantId } from "@/lib/tenant";
import { getFileBuffer, storedRefFromRow } from "@/lib/storage/files";
import { sanitizeFileName } from "@/lib/storage/paths";
import { missingTenantResponse } from "@/lib/storage/tenant";
import { buildStoreZip } from "@/lib/storage/zip";
import { fileLogLabel } from "@/lib/attachments/filename";

export const maxDuration = 60;

function uniqueZipName(used: Set<string>, name: string): string {
  const safe = sanitizeFileName(name) || "file";
  if (!used.has(safe)) {
    used.add(safe);
    return safe;
  }
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : "";
  let n = 2;
  let candidate = `${stem}-${n}${ext}`;
  while (used.has(candidate)) {
    n += 1;
    candidate = `${stem}-${n}${ext}`;
  }
  used.add(candidate);
  return candidate;
}

// GET /api/admin/storage/export-hosted — ZIP of remaining hosted objects
export async function GET() {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();

  const db = await getTenantDb();
  const hostedAttachments = await db.query.attachments.findMany({
    where: isNotNull(attachments.storageKey),
  });
  const hostedMinutes = await db.query.minutesFiles.findMany({
    where: isNotNull(minutesFiles.storageKey),
  });

  const used = new Set<string>();
  const entries: { name: string; data: Buffer }[] = [];
  const limit = 200;

  for (const row of [...hostedAttachments, ...hostedMinutes].slice(0, limit)) {
    const stored = storedRefFromRow(row, tenantId);
    if (!stored || stored.kind !== "hosted") continue;
    try {
      const data = await getFileBuffer(stored, tenantId);
      const folder = "meetingId" in row ? "minutes" : "attachments";
      entries.push({
        name: `${folder}/${uniqueZipName(used, row.fileName)}`,
        data,
      });
    } catch (err) {
      console.error(`[/api/admin/storage/export-hosted] skip ${row.id} ${fileLogLabel(row.fileName)}:`, err);
    }
  }

  const zip = buildStoreZip(entries);
  return new NextResponse(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="hosted-files.zip"',
      "Cache-Control": "private, max-age=0",
    },
  });
}
