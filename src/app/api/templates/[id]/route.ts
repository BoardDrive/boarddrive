import { NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { requireRole } from "@/lib/api-auth";
import {
  getTemplate,
  updateTemplate,
  deleteTemplate,
  TemplateValidationError,
} from "@/lib/templates";
import type { MeetingType, TemplateUpdate } from "@/lib/types";

const VALID_MEETING_TYPES: MeetingType[] = [
  "REGULAR",
  "SPECIAL",
  "COMMITTEE",
  "COMMITTEE_OF_THE_WHOLE",
  "NOTICE_OF_QUORUM",
];

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER", "ADMIN", "PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { id } = await params;
  const tpl = await getTemplate(id);
  if (!tpl) return NextResponse.json({ error: "Template not found" }, { status: 404 });
  return NextResponse.json({ data: tpl });
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { id } = await params;
  const existing = await getTemplate(id);
  if (!existing) return NextResponse.json({ error: "Template not found" }, { status: 404 });

  const bodyResult = await readJson<TemplateUpdate>(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  if (
    body.meetingType !== undefined &&
    body.meetingType !== null &&
    !VALID_MEETING_TYPES.includes(body.meetingType as MeetingType)
  ) {
    return NextResponse.json(
      { error: `Invalid meeting type. Expected one of: ${VALID_MEETING_TYPES.join(", ")}` },
      { status: 400 }
    );
  }

  try {
    const updated = await updateTemplate(id, body);
    return NextResponse.json({ data: updated });
  } catch (err) {
    // A payload naming rows outside this template is the caller's mistake, not
    // a server fault — and the message names what was wrong with it.
    if (err instanceof TemplateValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("[/api/templates/[id]] update failed:", err);
    return NextResponse.json({ error: "Could not save the template." }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  // Deletion was Pro-only purely as a consequence of the DEFAULT one-template
  // cap. Templates are unlimited on every plan now, so managing them is too.
  const { id } = await params;
  const existing = await getTemplate(id);
  if (!existing) return NextResponse.json({ error: "Template not found" }, { status: 404 });

  await deleteTemplate(id);
  return NextResponse.json({ data: { success: true } });
}
