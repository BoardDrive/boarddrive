/**
 * What a published agenda stops allowing.
 *
 * A posted agenda is public notice: it says which body is meeting, when, and
 * what business it will take up. Once posted it stands through the meeting, so
 * the fields carrying that notice stop being editable — while everything that
 * merely *supports* the business already noticed stays open, because packets
 * are routinely supplemented after an agenda goes out.
 *
 * That split is the whole of this module (docs/published-agenda.md §2), and
 * the field list it turns on lives in `notice-freeze.ts` so the editor can
 * disable the same controls this module refuses:
 *
 *   frozen   — the meeting's date/time/location/type, which sections and items
 *              exist, their titles and order, and their privacy
 *   editable — descriptions, recommended actions, attachments, AI summaries,
 *              minutes
 *
 * **Amending is not blocked, it is made deliberate.** `POST /unpublish` →
 * edit → `POST /publish` is the path, it is SUPERUSER-only, and republishing
 * rewrites the artifact in Drive. An amended agenda is a new posting, which is
 * what it is in the real world too.
 *
 * Before this existed, exactly one guard in the whole API cared that a meeting
 * was published — you could not *move* an item out of one. Renaming an item,
 * adding one, deleting one, or marking one private (which removes it from the
 * public agenda entirely) were all permitted on a posted agenda.
 *
 * > The field split is a product decision that encodes a legal principle, not
 * > legal advice. See the caution in docs/published-agenda.md §2 before
 * > treating this as settled.
 */
import { NextResponse } from "next/server";
import {
  isNoticeFrozen,
  NOTICE_FIELDS,
  NOTICE_FREEZE_MESSAGE,
  type NoticeTable,
} from "./notice-freeze";

// The rule itself lives in `notice-freeze.ts` so the editor can read it too —
// it disables what this module refuses instead of letting the 403 be the
// user's first hint. This module is the enforcement half.
export { isNoticeFrozen, NOTICE_FIELDS };
export type { NoticeTable };

function denied(): NextResponse {
  return NextResponse.json({ error: NOTICE_FREEZE_MESSAGE }, { status: 403 });
}

/**
 * Guard a structural change — creating or deleting a section or item.
 *
 * There are no fields to inspect here: the act itself changes what business
 * was noticed.
 */
export function requireUnfrozenStructure(status: string): NextResponse | null {
  return isNoticeFrozen(status) ? denied() : null;
}

/**
 * Two notice values are "the same" when re-sending one changes no notice.
 *
 * Every notice field is a varchar, an enum, a boolean, or an integer, so
 * identity covers almost all of it. The two exceptions are worth being explicit
 * about: a cleared field reaches us as `""` where the row holds `null` (and the
 * reverse), and `sortOrder` may arrive as a numeric string from a form.
 */
function isSameNoticeValue(next: unknown, stored: unknown): boolean {
  if (next === stored) return true;
  const isEmpty = (v: unknown) => v === null || v === undefined || v === "";
  if (isEmpty(next) && isEmpty(stored)) return true;
  if (typeof next === "number" || typeof stored === "number") {
    return !isEmpty(next) && !isEmpty(stored) && String(next) === String(stored);
  }
  return false;
}

/**
 * Guard a field update, refusing only when the body changes notice.
 *
 * Field-granular on purpose: editing an item's `description` on a published
 * agenda has to keep working while editing its `title` must not, and both
 * arrive through the same PUT.
 *
 * Pass the request body — keys whose value is `undefined` are ignored, so a
 * client that spreads a whole object and changes one field is judged on what
 * it actually changed rather than on what it sent.
 *
 * Pass `current` — the row as it stands — and that judgement gets sharper: a
 * notice field re-sent with the value it already has is not a change either.
 * The item editor autosaves title, recommendedAction and recommendedActionType
 * alongside every keystroke in the description, so without this the supporting
 * material a published agenda is supposed to keep accepting could not be saved
 * at all. Omit `current` and the guard stays purely key-based, which is
 * strictly more conservative.
 */
export function requireUnfrozenFields(
  status: string,
  table: NoticeTable,
  body: Record<string, unknown>,
  current?: Record<string, unknown> | null
): NextResponse | null {
  if (!isNoticeFrozen(status)) return null;
  const frozen: readonly string[] = NOTICE_FIELDS[table];
  const touchesNotice = Object.keys(body).some((key) => {
    if (body[key] === undefined || !frozen.includes(key)) return false;
    if (current && key in current && isSameNoticeValue(body[key], current[key])) {
      return false;
    }
    return true;
  });
  return touchesNotice ? denied() : null;
}
