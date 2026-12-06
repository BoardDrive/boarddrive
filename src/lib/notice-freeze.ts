/**
 * The published-agenda freeze, stated once for both sides of the wire.
 *
 * `publish-freeze.ts` enforces this in the API. It cannot be imported by a
 * client component (it builds `NextResponse` bodies), and until this module
 * existed the editor had no way to know the rule — so it offered every control
 * on a published agenda and let the 403 be the explanation. That is the bug
 * this file exists to close: the editor now disables what the API will refuse
 * and says why, and both halves read the same list.
 *
 * The reasoning behind the split — notice versus supporting material — is in
 * publish-freeze.ts and docs/published-agenda.md §2. Change the split there and
 * here together, or the UI starts lying.
 */

/** ARCHIVED is frozen for the same reason PUBLISHED is, and more so. */
export function isNoticeFrozen(status: string): boolean {
  return status === "PUBLISHED" || status === "ARCHIVED";
}

/**
 * Fields that carry public notice, by table. Anything absent is supporting
 * material and stays editable after publication.
 *
 * `isPrivate` is here because making a section or item private removes it from
 * the public agenda — the same change to notice as deleting it, arrived at
 * from a different direction.
 */
export const NOTICE_FIELDS = {
  meeting: ["date", "time", "location", "type", "title"],
  section: ["title", "sortOrder", "isPrivate"],
  // `recommendedAction` is deliberately absent. It is board-only in every
  // renderer — `agenda-model.ts` emits it just for `boardVersion`, and the
  // viewer gates it on `showBoardOnly` — so it never reaches the public
  // agenda and cannot be part of the notice the public received. Boards
  // refine the wording of a motion right up to the meeting; the section-level
  // equivalent (`sections.motion`) was already editable after publication.
  item: ["title", "sortOrder", "isPrivate"],
} as const;

export type NoticeTable = keyof typeof NOTICE_FIELDS;

/** The one sentence, used by the API's 403 body and by the editor banner. */
export const NOTICE_FREEZE_MESSAGE =
  "This agenda is published. Unpublish it to change the agenda itself — " +
  "you can still add descriptions and attachments.";

/**
 * The same rule as `NOTICE_FIELDS`, written for a secretary rather than a
 * column list — one pair per editing surface, because "what is locked" reads
 * differently on the whole agenda than it does inside one item.
 *
 * Keep these in step with `NOTICE_FIELDS`. A field that moves between locked
 * and editable without its sentence moving too is worse than no banner at all.
 */
export const NOTICE_FREEZE_SUMMARY = {
  meeting: {
    locked: [
      "The meeting title, date, time, location and type",
      "Adding, deleting or reordering sections and items",
      "Section and item titles",
      "Which sections and items are private",
    ],
    editable: [
      "Descriptions and background",
      "Recommended actions",
      "Attachments",
      "Minutes",
    ],
  },
  item: {
    locked: [
      "The item title",
      "Its position and privacy on the agenda",
    ],
    editable: [
      "Description and background",
      "The recommended action",
      "Attachments",
      "Private note",
    ],
  },
} as const;

export type NoticeFreezeScope = keyof typeof NOTICE_FREEZE_SUMMARY;
