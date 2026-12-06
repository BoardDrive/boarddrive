/**
 * The meeting holding a FREE district's one release, as the client is told
 * about it. Pure and client-safe: the server builds one in `plan-limits.ts`,
 * and refusals, `/api/config/public` and the editor's notices all carry it.
 *
 * `url` is a relative path to the meeting's editor, already prefixed with the
 * district's slug.
 */
export interface ReleasedMeetingRef {
  id: string;
  title: string;
  /** YYYY-MM-DD */
  date: string;
  url: string;
}

/** `“Regular Meeting” (Nov 5, 2026)` — how a refusal names the meeting. */
export function releasedMeetingPhrase(ref: { title: string; date: string }): string {
  const title = ref.title.trim() || "Untitled meeting";
  const d = new Date(ref.date + "T00:00:00");
  if (Number.isNaN(d.getTime())) return `“${title}”`;
  const when = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return `“${title}” (${when})`;
}

/** Read a ref out of a JSON body; anything malformed is simply absent. */
export function parseReleasedMeeting(value: unknown): ReleasedMeetingRef | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (
    typeof v.id === "string" &&
    typeof v.title === "string" &&
    typeof v.date === "string" &&
    typeof v.url === "string"
  ) {
    return { id: v.id, title: v.title, date: v.date, url: v.url };
  }
  return null;
}
