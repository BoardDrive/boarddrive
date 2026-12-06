import { NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { requireRole } from "@/lib/api-auth";
import { createMeetingDraftFolder } from "@/lib/google/drive";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { getTenantId, getTenantPlan } from "@/lib/tenant";
import { freeCreateStatusDenial } from "@/lib/plan-limits";
import { invalidCreatableStatus, invalidMeetingFields } from "@/lib/meeting-validation";
import { applyTemplateToMeeting } from "@/lib/meeting-template-apply";
import { driveWritesEnabled } from "@/lib/storage/writes-to";

// POST /api/meetings - Create a new meeting (ADMIN only)
export async function POST(request: NextRequest) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const { title, type, date, time, location, status } = body;

  if (!title || !date || !time || !location) {
    return NextResponse.json(
      { error: "Missing required fields: title, date, time, location" },
      { status: 400 }
    );
  }

  const invalid = invalidMeetingFields({ title, type, date, time, location });
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  // A meeting could be born PUBLISHED: the column said posted while publishedAt
  // was null, no Drive folder had been made (the block below only makes one for
  // DRAFT), no agenda PDF existed and no summary had run. Publishing is a
  // transition with side effects, so it stays on POST /publish.
  const invalidStatus = invalidCreatableStatus(status);
  if (invalidStatus) return NextResponse.json({ error: invalidStatus }, { status: 400 });
  // FREE: a meeting can leave DRAFT only through the release gate, so it is
  // never created outside DRAFT.
  const freeDenial = freeCreateStatusDenial(await getTenantPlan(), status);
  if (freeDenial) return freeDenial;

  const [meeting] = await db
    .insert(meetings)
    .values({
      title,
      type: type || "REGULAR",
      date,
      time,
      location,
      status: status || "DRAFT",
    })
    .returning();

  // The dashboard creates a meeting and fills it from a template in this one
  // request (`applyTemplate`, optionally naming `templateId`; else the ★
  // default). Best-effort, as it was as a second call: the meeting stands
  // either way. It runs alongside the Drive folder, which is a Google call.
  const fillFromTemplate = body.applyTemplate === true
    ? applyTemplateToMeeting(db, {
        meetingId: meeting.id,
        meetingType: meeting.type,
        templateId: typeof body.templateId === "string" && body.templateId ? body.templateId : undefined,
        createdBy: result.user.id,
      }).catch((err) => {
        console.error("[/api/meetings] template application failed (non-fatal):", err);
        return null;
      })
    : Promise.resolve(null);

  // Create the per-meeting Drive folder for draft meetings (non-fatal).
  // Named "Draft - YYYY-MM-DD Title"; renamed in place on publish. Only for a
  // district that writes to Drive today: a hosted district has no root folder,
  // so the attempt could only fail.
  const draftFolder = (async () => {
    if (meeting.status !== "DRAFT") return;
    try {
      const tenantId = await getTenantId();
      if (tenantId && !(await driveWritesEnabled(tenantId))) return;
      const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
      await createMeetingDraftFolder(cred, meeting.id, meeting.date, meeting.title);
    } catch (err) {
      console.error("[/api/meetings] Drive folder creation failed (non-fatal):", err);
    }
  })();

  const [template] = await Promise.all([fillFromTemplate, draftFolder]);

  return NextResponse.json(
    { data: { ...meeting, sections: [], ...(template ? { template } : {}) } },
    { status: 201 },
  );
}
