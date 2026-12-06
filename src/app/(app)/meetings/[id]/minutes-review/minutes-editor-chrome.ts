/**
 * What is left of this module after the three editors' headers became one
 * component.
 *
 * The chrome tile the top rows are built from moved to `@/lib/editor-chrome`,
 * where agenda edit and item edit can reach it too — it was copied into both of
 * them by hand before, which is how those rows drifted apart. The
 * "{meeting title} · {date}" line that used to sit under the "Draft Minutes"
 * heading went with the move: the meeting is a date tile in the action row now
 * (`MeetingDateTile`), in the same place on all three pages.
 */

/** The "Generate AI Minutes" call-to-action shown when no run exists yet —
 *  sized like a sidebar nav row (h-12) so it reads as a real destination
 *  rather than a small inline action, in both editors alike. */
export const GENERATE_AI_BUTTON_CLASS = "h-12 gap-2 rounded-lg px-4 text-base shrink-0";
