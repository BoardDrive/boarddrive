/**
 * The shape of minutes finalized in BoardDrive. No server imports — the route,
 * the page and the editor share this file.
 *
 * Finalizing is the in-app version of "Open in Google" and the same ONE-WAY
 * DOOR (`google-doc-export.ts`): the draft fields are assembled once into a
 * single document, the fields freeze for everyone (`frozen.ts`), and from then
 * on that document is the minutes. "Return to draft" deletes the document and
 * unfreezes the fields as they were — and it is offered only while nobody has
 * edited the document, because after that going back would throw work away
 * and there is nothing the fields can do that the document cannot.
 */

/** Largest document the editor may save, in characters of HTML. */
export const MINUTES_FINALIZED_MAX_HTML = 2_000_000;

export interface MinutesFinalizedDoc {
  html: string;
  /** The header as edited; null until it has been, when it follows the meeting. */
  letterhead: MinutesLetterhead | null;
  /** ISO — when the draft was finalized. */
  createdAt: string;
  /** ISO — the last save that changed the document. */
  updatedAt: string;
  /** Has anyone changed it since it was finalized? Ends Return to draft. */
  edited: boolean;
  finalizedByName: string | null;
}

/**
 * The header drawn above the document, on screen and in the .docx — the agenda
 * PDF's header (`AgendaHeader` in `src/lib/pdf/agenda-pdf.tsx`): logo, two
 * strong lines, a dark rule, then date, time and location. Edited on the
 * sheet beside the document rather than inside its HTML; the secretary's
 * version is stored with the document (`minutesFinalized.letterhead`) and is
 * what every export prints.
 */
export interface MinutesLetterhead {
  /** Already says "Minutes" — see minutesTitle. */
  title: string;
  districtName: string;
  dateLine: string;
  /** Empty when the date line is an override that carries its own time. */
  timeLine: string;
  locationLine: string;
}

export const LETTERHEAD_FIELDS = [
  "title",
  "districtName",
  "dateLine",
  "timeLine",
  "locationLine",
] as const satisfies ReadonlyArray<keyof MinutesLetterhead>;

/** Longest a header line may be once saved. */
export const LETTERHEAD_MAX_LINE = 300;

/**
 * A letterhead from untrusted input: every field a string, trimmed to one
 * line. Null when it is not an object of strings.
 */
export function parseLetterhead(input: unknown): MinutesLetterhead | null {
  if (!input || typeof input !== "object") return null;
  const out = {} as MinutesLetterhead;
  for (const field of LETTERHEAD_FIELDS) {
    const value = (input as Record<string, unknown>)[field];
    if (typeof value !== "string") return null;
    out[field] = value.replace(/\s+/g, " ").trim().slice(0, LETTERHEAD_MAX_LINE);
  }
  return out;
}

/**
 * "Regular Board Meeting" → "Regular Board Meeting Minutes", so the big line
 * says what the document is the way the packet's says "Working Agenda". A
 * title that already names the minutes is left alone.
 */
export function minutesTitle(meetingTitle: string): string {
  return /\bminutes\b/i.test(meetingTitle) ? meetingTitle : `${meetingTitle} Minutes`;
}
