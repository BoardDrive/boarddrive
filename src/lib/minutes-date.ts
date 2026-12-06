/**
 * Date reconciliation for approved-minutes uploads.
 *
 * Minutes are filed under the meeting they COVER, not the meeting that
 * approved them — a board approving the December 10 minutes on December 25
 * produces one document that names both dates. Secretaries were filing that
 * document under December 25, which is the date they were looking at when they
 * clicked upload. `/api/meetings/[id]/minutes-file/date-check` reads the first
 * page and compares what it finds against the meeting the upload is bound to;
 * these are the pure parts of that comparison, kept out of the route so they
 * can be tested without a model call.
 *
 * Client-safe: no database, no `next/server`, no `@/ee`.
 */

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const US_SLASH_RE = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/;
const LONG_FORM_RE =
  /^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/;
const DAY_FIRST_RE = /^(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})$/;

const MONTHS: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** Whether y-m-d names a day that exists (rejects 2025-02-30, month 13, …). */
function isRealDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

function build(year: number, month: number, day: number): string | null {
  if (!isRealDate(year, month, day)) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * Normalize a date a model (or a human) wrote into `YYYY-MM-DD`.
 *
 * The prompt asks for ISO, and most of the time that is what comes back. The
 * other forms are handled because the failure mode of not handling them is the
 * worst one available here: an unparsed date reads as "no date found", which
 * downgrades a real mismatch into a shrug the uploader can click past.
 *
 * Two-digit years are read as 20xx. Minutes older than 1999 are not being
 * uploaded to this app, and a document that writes "12/10/99" means 2099 far
 * less often than it means a typo.
 *
 * Returns null for anything that isn't a single unambiguous calendar date.
 */
export function normalizeDateString(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().replace(/\s+/g, " ");
  if (!value) return null;

  const iso = ISO_RE.exec(value);
  if (iso) return build(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const slash = US_SLASH_RE.exec(value);
  if (slash) {
    const year = Number(slash[3]);
    return build(year < 100 ? 2000 + year : year, Number(slash[1]), Number(slash[2]));
  }

  const long = LONG_FORM_RE.exec(value);
  if (long) {
    const month = MONTHS[long[1].toLowerCase()];
    if (!month) return null;
    return build(Number(long[3]), month, Number(long[2]));
  }

  const dayFirst = DAY_FIRST_RE.exec(value);
  if (dayFirst) {
    const month = MONTHS[dayFirst[2].toLowerCase()];
    if (!month) return null;
    return build(Number(dayFirst[3]), month, Number(dayFirst[1]));
  }

  return null;
}

export type MinutesDateVerdict = "match" | "mismatch" | "unknown";

/**
 * Compare the date read off the minutes against the meeting being uploaded to.
 *
 * "unknown" is a deliberate third answer rather than a mismatch. A cover page
 * that gives no readable meeting date — a scan with no text layer, minutes that
 * only carry a header image — is not evidence of the wrong meeting, and
 * reporting it as one would train secretaries to click through the warning that
 * is supposed to stop them.
 */
export function compareMinutesDates(
  detected: string | null | undefined,
  meetingDate: string | null | undefined
): MinutesDateVerdict {
  const found = normalizeDateString(detected);
  const target = normalizeDateString(meetingDate);
  if (!found || !target) return "unknown";
  return found === target ? "match" : "mismatch";
}

/** "December 10, 2025" from "2025-12-10". Returns the input if unparseable. */
export function formatMinutesDate(iso: string | null | undefined): string {
  const normalized = normalizeDateString(iso);
  if (!normalized) return typeof iso === "string" ? iso : "";
  return new Date(`${normalized}T00:00:00`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}
