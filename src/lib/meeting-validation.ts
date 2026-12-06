/**
 * Boundary validation for the meeting detail fields.
 *
 * Shared by `POST /api/meetings` and `PUT /api/meetings/[id]` so the two cannot
 * drift: the create route validated `date` and `type` and nothing else, and the
 * update route validated nothing at all. Everything unvalidated reached
 * Postgres as-is, where a bad `type` hit the enum and a null `title` hit NOT
 * NULL — a 500 where the caller should have been told what was wrong, and on
 * the update path a 500 *after* the attachment renames had already run.
 *
 * Hand-rolled on purpose; this repo has no validation library (see CLAUDE.md).
 * Returns a human-readable message, or null when the fields are acceptable.
 * Every field is optional — the update route sends only what changed — so a
 * field that is `undefined` is "not being set", while a field that is present
 * has to be right.
 */
import { MEETING_TYPES, type MeetingType } from "./types";

/**
 * Statuses a meeting may be CREATED in.
 *
 * Deliberately not the full `MeetingStatus` union: PUBLISHED and ARCHIVED carry
 * side effects (publishedAt, the Drive folder rename, the agenda artifact, the
 * summary workflow) that only their transition routes perform, so a meeting
 * born in either state is a meeting whose record never matches what happened.
 */
export const CREATABLE_MEETING_STATUSES = ["DRAFT", "REVIEW"] as const;
export type CreatableMeetingStatus = (typeof CREATABLE_MEETING_STATUSES)[number];

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface MeetingFieldInput {
  title?: unknown;
  type?: unknown;
  date?: unknown;
  time?: unknown;
  location?: unknown;
}

/** The first problem with these fields, or null when there is none. */
export function invalidMeetingFields(input: MeetingFieldInput): string | null {
  const { title, type, date, time, location } = input;

  if (title !== undefined && (typeof title !== "string" || title.trim().length === 0)) {
    return "Title must be a non-empty string.";
  }
  if (type !== undefined && !MEETING_TYPES.includes(type as MeetingType)) {
    return `Invalid meeting type. Expected one of: ${MEETING_TYPES.join(", ")}`;
  }
  if (date !== undefined && (typeof date !== "string" || !DATE_PATTERN.test(date))) {
    return "Invalid date format. Expected YYYY-MM-DD";
  }
  if (time !== undefined && typeof time !== "string") {
    return "Time must be a string.";
  }
  if (location !== undefined && typeof location !== "string") {
    return "Location must be a string.";
  }
  return null;
}

/** Validate a creation status, or null when it is acceptable (or omitted). */
export function invalidCreatableStatus(status: unknown): string | null {
  if (status === undefined) return null;
  if (!CREATABLE_MEETING_STATUSES.includes(status as CreatableMeetingStatus)) {
    return `A new meeting starts as one of: ${CREATABLE_MEETING_STATUSES.join(
      ", "
    )}. Publishing and archiving are transitions with their own routes.`;
  }
  return null;
}
