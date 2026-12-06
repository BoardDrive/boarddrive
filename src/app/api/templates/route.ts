import { NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { requireRole } from "@/lib/api-auth";
import { listTemplates, createTemplate } from "@/lib/templates";
import type { CreateTemplateInput, MeetingType } from "@/lib/types";

const VALID_MEETING_TYPES: MeetingType[] = [
  "REGULAR",
  "SPECIAL",
  "COMMITTEE",
  "COMMITTEE_OF_THE_WHOLE",
  "NOTICE_OF_QUORUM",
];

// GET /api/templates — list every template for the current tenant.
// Authenticated users only; the editor and meeting-create flow both use this.
export async function GET() {
  const result = await requireRole("SUPERUSER", "ADMIN", "PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const data = await listTemplates();
  return NextResponse.json({ data });
}

// POST /api/templates — create a new template (SUPERUSER/PLATFORM_ADMIN only).
// Unlimited on every plan. This was the one plan gate expressed as a quota
// (DEFAULT capped at 1) rather than a capability, which is why it had no
// toggle and could not join the registry.
export async function POST(request: NextRequest) {
  const result = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const bodyResult = await readJson<Partial<CreateTemplateInput>>(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  if (!body.name || typeof body.name !== "string" || !body.name.trim()) {
    return NextResponse.json({ error: "Template name is required" }, { status: 400 });
  }
  if (
    body.meetingType &&
    !VALID_MEETING_TYPES.includes(body.meetingType as MeetingType)
  ) {
    return NextResponse.json(
      { error: `Invalid meeting type. Expected one of: ${VALID_MEETING_TYPES.join(", ")}` },
      { status: 400 }
    );
  }

  const created = await createTemplate(
    {
      name: body.name.trim(),
      meetingType: body.meetingType ?? null,
      isDefault: body.isDefault ?? false,
      sourceTemplateId: body.sourceTemplateId,
    },
    result.user.id
  );

  return NextResponse.json({ data: created }, { status: 201 });
}
