import { NextRequest, NextResponse } from "next/server";
import { requireMeetingAccess } from "@/lib/api-helpers";
import { requireFeature } from "@/lib/features-server";
import { requireAiQuota } from "@/lib/ai-quota";
import { readUploadSource } from "@/lib/upload-source";
import { compareMinutesDates, normalizeDateString } from "@/lib/minutes-date";
import { extractTextFromFile, readMinutesCoverDate } from "@/ee";

/**
 * POST /api/meetings/[id]/minutes-file/date-check
 *
 * The optional review in front of an approved-minutes upload. Reads the first
 * page of the document the secretary is about to file and reports whether the
 * meeting date printed on it is the meeting they are filing it under.
 *
 * Advisory only — it never uploads, never writes, and returning "mismatch" does
 * not block anything. The upload route is unchanged and still accepts the file
 * on its own; this exists so the person clicking upload sees the December 10
 * on the page before they file it under December 25.
 *
 * Takes the same two body shapes as the upload it precedes (multipart bytes, or
 * a Drive file id to fetch) so the modal can check either kind of pick.
 */

// The answer is in the letterhead. One page keeps the extraction fast and keeps
// the later pages — where the approval and signature dates live — out of the
// excerpt entirely. Word documents have no page count to trim by; the character
// cap in the EE prompt builder bounds those instead.
const FIRST_PAGE_ONLY = 1;
const FIRST_PAGE_MAX_CHARS = 4_000;

// Text extraction (with an OCR fallback for scanned pages) plus one model
// call — the same ceiling the other AI routes take.
export const maxDuration = 60;

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: RouteContext) {
  const { id } = await params;

  // Same role floor as the upload itself — this reads the contents of a file
  // bound for a meeting's records folder.
  const access = await requireMeetingAccess(id, "SUPERUSER");
  if ("response" in access) return access.response;
  const { user, meeting } = access;

  const gate = await requireFeature("aiMinutesDateCheckEnabled");
  if (gate) return gate;

  // Charge the district's daily AI allowance, after the auth and capability
  // gates so a rejected request never spends budget.
  const quota = await requireAiQuota();
  if (quota) return quota;

  const source = await readUploadSource(request, user.id);
  if ("response" in source) return source.response;

  const unknown = (note: string) =>
    NextResponse.json({
      data: {
        verdict: "unknown" as const,
        meetingDate: meeting.date,
        detectedDate: null,
        approvalDate: null,
        quote: null,
        confidence: null,
        note,
      },
    });

  let firstPage: string | null;
  try {
    firstPage = await extractTextFromFile(
      source.buffer,
      source.mimeType,
      source.fileName ?? "minutes",
      { maxPages: FIRST_PAGE_ONLY, maxChars: FIRST_PAGE_MAX_CHARS }
    );
  } catch (err) {
    // Includes RedactionFailedError, which fails closed by design — nothing
    // goes to the model when redaction could not run.
    console.error(`[/api/meetings/${id}/minutes-file/date-check] extraction failed:`, err);
    return unknown("This file's text could not be read, so the date wasn't checked.");
  }

  if (!firstPage || firstPage.trim().length < 20) {
    return unknown(
      "No readable text on the first page — a scanned image, or a format without a text layer."
    );
  }

  const reading = await readMinutesCoverDate(firstPage);
  if (!reading) {
    return unknown("The date check didn't finish. You can still upload.");
  }

  const detectedDate = normalizeDateString(reading.meetingDate);
  const verdict = compareMinutesDates(detectedDate, meeting.date);

  return NextResponse.json({
    data: {
      verdict,
      meetingDate: meeting.date,
      detectedDate,
      approvalDate: normalizeDateString(reading.approvalDate),
      // The quote is only evidence for a date that was actually read.
      quote: detectedDate ? reading.quote : null,
      confidence: detectedDate ? reading.confidence : null,
      note:
        verdict === "unknown"
          ? "The first page doesn't state a meeting date plainly, so there was nothing to compare."
          : null,
    },
  });
}
