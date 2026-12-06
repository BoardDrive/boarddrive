/**
 * Shared types and parsing for the approved-minutes date check.
 *
 * The model is asked one narrow question about the first page of a minutes
 * document: which meeting do these minutes cover? That is deliberately NOT the
 * same question as "what dates appear on this page" — an approved set of
 * minutes normally carries at least two, the meeting's own date and the date
 * the board approved them, and filing the document under the approval date is
 * exactly the mistake this feature exists to catch.
 *
 * Kept out of openai-compat.ts so the prompt shape and the response parsing can
 * be read and tested without a gateway client.
 */

export interface MinutesDateReading {
  /**
   * The date of the meeting the minutes describe, `YYYY-MM-DD`, or null when
   * the page does not state one readably. Normalized by the caller — a model
   * that answers "December 10, 2025" is still useful.
   */
  meetingDate: string | null;
  /** The approval/signature date, when the page carries one. Reported, never compared. */
  approvalDate: string | null;
  /** The line the meeting date was read from, so a warning can show its evidence. */
  quote: string | null;
  confidence: "high" | "medium" | "low";
}

/** Text budget for the excerpt sent to the model. The answer is on page one. */
export const MINUTES_DATE_MAX_CHARS = 4_000;

export const MINUTES_DATE_RESPONSE_SHAPE = `Respond with JSON only, no prose and no code fence:
{
  "meetingDate": "YYYY-MM-DD or null",
  "approvalDate": "YYYY-MM-DD or null",
  "quote": "the exact line the meeting date came from, or null",
  "confidence": "high | medium | low"
}`;

export function buildMinutesDateUserMessage(firstPageText: string): string {
  return [
    "Here is the beginning of an approved minutes document. Identify the date of the MEETING these minutes are a record of.",
    "",
    MINUTES_DATE_RESPONSE_SHAPE,
    "",
    "--- BEGIN DOCUMENT ---",
    firstPageText.slice(0, MINUTES_DATE_MAX_CHARS),
    "--- END DOCUMENT ---",
  ].join("\n");
}

function readString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === "null" || trimmed.toLowerCase() === "unknown") {
    return null;
  }
  return trimmed;
}

/**
 * Turn a parsed JSON payload into a reading.
 *
 * Confidence falls back to "low" rather than "high" for an unrecognised value:
 * every downgrade here costs a secretary one extra glance, and every wrongly
 * confident answer files minutes under the wrong meeting.
 */
export function toMinutesDateReading(payload: unknown): MinutesDateReading | null {
  if (!payload || typeof payload !== "object") return null;
  const raw = payload as Record<string, unknown>;
  const confidence = readString(raw.confidence)?.toLowerCase();
  return {
    meetingDate: readString(raw.meetingDate),
    approvalDate: readString(raw.approvalDate),
    quote: readString(raw.quote)?.slice(0, 300) ?? null,
    confidence:
      confidence === "high" || confidence === "medium" ? confidence : "low",
  };
}
