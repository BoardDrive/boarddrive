import { getTenantDb } from "@/lib/db/tenant-db";
import {
  meetings as meetingsTable,
  sections as sectionsTable,
  agendaItems as agendaItemsTable,
} from "@/lib/db/schema";
import { eq, asc } from "drizzle-orm";
import { uploadFile, deleteFile, getOrCreateRecordsFolder } from "@/lib/google/drive";
import { credentialForTenant } from "@/lib/google/drive-credential";
import { generateSummaryPdf } from "@/ee/pdf/summary-generator";
import { loadMeetingLogo } from "@/lib/pdf/logo";
import type { SummarySectionData } from "@/ee/pdf/summary-generator";
import { getTenantSetting } from "@/lib/settings";
import { splitItemTitle } from "@/lib/pdf/agenda-pdf";
import { driveWritesEnabled } from "@/lib/storage/writes-to";

export interface MeetingSummaryPayload {
  meetingId: string;
  tenantId: string;
}

interface MeetingData {
  id: string;
  title: string;
  date: string;
  type: string;
  time: string;
  location: string;
  driveFolderId: string | null;
}

// ── Step: load meeting metadata from DB ──────────────────────

async function loadMeetingData(meetingId: string, tenantId: string): Promise<MeetingData> {
  "use step";
  // Durable step: resolve the tenant DB explicitly — ambient request context
  // can't be trusted across step suspension.
  const db = await getTenantDb(tenantId);
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetingsTable.id, meetingId),
    columns: { id: true, title: true, date: true, type: true, time: true, location: true, driveFolderId: true },
  });
  if (!meeting) throw new Error(`Meeting ${meetingId} not found in tenant ${tenantId}`);
  return meeting;
}

// ── Step: build PDF from existing item summaries, delete old, upload ─────────

async function buildAndUploadSummaryPdf(meetingId: string, meeting: MeetingData, tenantId: string): Promise<void> {
  "use step";
  // Durable step: re-resolved per call rather than threaded in, same rule as
  // the tenant DB handle — never cache a credential across a suspension
  // boundary.
  const cred = await credentialForTenant(tenantId);

  const db = await getTenantDb(tenantId);
  const sectionRows = await db.query.sections.findMany({
    where: eq(sectionsTable.meetingId, meetingId),
    orderBy: [asc(sectionsTable.sortOrder)],
  });

  const summarySections: SummarySectionData[] = await Promise.all(
    sectionRows.map(async (s) => {
      const itemRows = await db.query.agendaItems.findMany({
        where: eq(agendaItemsTable.sectionId, s.id),
        orderBy: [asc(agendaItemsTable.sortOrder)],
      });
      // itemSummary, not aiSummary: this PDF renders the AI-generated board
      // summary, never the staffer's hand-typed Private note.
      const items = itemRows
        .filter((i) => i.itemSummary)
        .map((i) => {
          const { letter, body } = splitItemTitle(i.title);
          return {
            title: body,
            summary: i.itemSummary!,
            letter,
          };
        });
      return { title: s.title, isPrivate: s.isPrivate, items };
    })
  );

  const totalItems = summarySections.reduce((n, s) => n + s.items.length, 0);
  if (totalItems === 0) {
    console.log(`[meeting-summary-workflow] No item summaries to render for ${meetingId}`);
    return;
  }

  // The Drive copy is an ARCHIVE — GET /api/meetings/[id]/summary-pdf renders
  // this document fresh on every click and never reads summaryPdfDriveId — so
  // a district writing to hosted storage simply does not get one. Checked
  // before the PDF is built: rendering it only to discard it wastes the work.
  //
  // This writer previously had no gate at all, and worse than the publish one:
  // the upload below falls back to the Drive ROOT when a meeting has no
  // folder, so it wrote into Drive even for districts that never connected it.
  if (!(await driveWritesEnabled(tenantId))) {
    console.log(
      `[meeting-summary-workflow] Hosted file storage for ${tenantId} — skipping the Drive archive copy for ${meetingId}`
    );
    return;
  }

  const [districtName, logoBytes, meetingRow] = await Promise.all([
    getTenantSetting("districtName", tenantId),
    loadMeetingLogo(tenantId),
    db.query.meetings.findFirst({
      where: eq(meetingsTable.id, meetingId),
      columns: { summaryPdfDriveId: true },
    }),
  ]);

  const pdfBytes = await generateSummaryPdf({
    meetingTitle: meeting.title,
    meetingDate: meeting.date,
    meetingType: meeting.type,
    meetingTime: meeting.time || undefined,
    meetingLocation: meeting.location || undefined,
    districtName: districtName ?? "",
    isBoard: true,
    sections: summarySections,
    logoBytes,
  });

  // Delete the old summary PDF from Drive before uploading the new one
  if (meetingRow?.summaryPdfDriveId) {
    try {
      await deleteFile(cred, meetingRow.summaryPdfDriveId);
    } catch (err) {
      console.error(`[meeting-summary-workflow] Failed to delete old summary PDF:`, err);
    }
  }

  const fileName = `${meeting.date} ${meeting.title} - Board Summary.pdf`;
  // Generated outputs go in the meeting's "Records" subfolder, away from the
  // agenda attachments. Fall back to the root when there's no meeting folder.
  const targetFolderId = meeting.driveFolderId
    ? await getOrCreateRecordsFolder(cred, meeting.driveFolderId)
    : undefined;
  const uploaded = await uploadFile(cred,
    fileName,
    "application/pdf",
    Buffer.from(pdfBytes),
    targetFolderId
  );

  await db
    .update(meetingsTable)
    .set({ summaryPdfDriveId: uploaded.id, updatedAt: new Date() })
    .where(eq(meetingsTable.id, meetingId));

  console.log(`[meeting-summary-workflow] Summary PDF uploaded for ${meetingId} (${uploaded.id})`);
}

// ── Orchestrator ─────────────────────────────────────────────

export async function meetingSummaryWorkflow(
  payload: MeetingSummaryPayload
): Promise<void> {
  "use workflow";
  const { meetingId, tenantId } = payload;

  const meeting = await loadMeetingData(meetingId, tenantId);
  await buildAndUploadSummaryPdf(meetingId, meeting, tenantId);
}
