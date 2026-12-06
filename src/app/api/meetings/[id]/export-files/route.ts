import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { getTenantId } from "@/lib/tenant";
import { requireMeetingAccess } from "@/lib/api-helpers";
import { getFileBuffer, storedRefFromRow } from "@/lib/storage/files";
import { hasStoredBytes } from "@/lib/storage/file-ref";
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

// GET /api/meetings/[id]/export-files — ZIP of this meeting's stored files
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const access = await requireMeetingAccess(id, "SUPERUSER");
  if ("response" in access) return access.response;

  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();

  const db = await getTenantDb();
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: { id: true, date: true, title: true },
    with: {
      sections: {
        with: {
          items: {
            with: { attachments: true },
          },
        },
      },
      minutesFiles: true,
    },
  });
  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  const used = new Set<string>();
  const entries: { name: string; data: Buffer }[] = [];

  for (const section of meeting.sections) {
    for (const item of section.items) {
      for (const att of item.attachments) {
        if (!hasStoredBytes(att)) continue;
        const stored = storedRefFromRow(att, tenantId);
        if (!stored) continue;
        try {
          const data = await getFileBuffer(stored, tenantId);
          entries.push({
            name: `attachments/${uniqueZipName(used, att.fileName)}`,
            data,
          });
        } catch (err) {
          console.error(`[/api/meetings/[id]/export-files] meeting ${id}: skip attachment ${att.id} ${fileLogLabel(att.fileName)}:`, err);
        }
      }
    }
  }

  used.clear();
  for (const minutes of meeting.minutesFiles) {
    if (!hasStoredBytes(minutes)) continue;
    const stored = storedRefFromRow(minutes, tenantId);
    if (!stored) continue;
    try {
      const data = await getFileBuffer(stored, tenantId);
      entries.push({
        name: `minutes/${uniqueZipName(used, minutes.fileName)}`,
        data,
      });
    } catch (err) {
      console.error(`[/api/meetings/[id]/export-files] meeting ${id}: skip minutes ${minutes.id} ${fileLogLabel(minutes.fileName)}:`, err);
    }
  }

  const zip = buildStoreZip(entries);
  const ascii = `files-${meeting.date}.zip`.replace(/[^\x20-\x7e]/g, "_");
  return new NextResponse(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${ascii}"`,
      "Cache-Control": "private, max-age=0",
    },
  });
}
