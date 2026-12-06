/**
 * The closed-session boundary for AI processing.
 *
 * Private sections and private items are how this app represents closed
 * session — student discipline, special education, personnel, negotiations.
 * But "private" is broader than that in practice: a superuser also marks
 * something private simply to give the board information the public doesn't
 * need to see (while still being able to ask for it) — not every private row
 * is closed-session material. `src/ee/ai/openai-compat.ts` sends agenda prose to
 * the vendor *unredacted* on the stated assumption that "the closed-session gate
 * is the control that covers it" — except for the board-facing tools, which
 * redact through `redactBoardItem` (see below). This module is that gate: anything that builds a prompt out of agenda rows filters through it
 * before the provider call, for the general-purpose, broadly-available AI
 * features (item summaries, minutes, podcasts, and so on).
 *
 * Three rules, and the second and third are the ones that kept getting missed:
 *   1. a private SECTION never leaves,
 *   2. a private ITEM never leaves, even when it sits in a public section, and
 *   3. a private ATTACHMENT never leaves, even when it sits on a public item.
 *
 * Tagging a section `[PRIVATE]` in the prompt is not a control — the content
 * has already left the building by then. Filter, don't annotate.
 *
 * What may cross the boundary depends on who reads what the model writes:
 *
 *   PUBLIC output (minutes, attachment descriptions and file names on the
 *     agenda): rules 1-3 hold with no exception and no override. Nothing written
 *     for the board or administrators — the Private note, the board summary —
 *     goes in (`src/ee/minutes/private-note-guard.test.ts` enforces it).
 *   BOARD output (item summary, podcast, phone briefing): private sections and
 *     items are still removed here. Within an open-session item, everything the
 *     board can open in the app is included — the Private note and every
 *     attachment, private ones too, an attachment's summary requiring its own
 *     `aiConsent`. All of it is built by `redactBoardItem`
 *     (`src/lib/board-context.ts`), one function for all three tools, and
 *     PII-redacted.
 *   ADMIN output (AI Quality Review and the targeted item reviews): superusers
 *     only (`canUseAiReviews`, at the trigger and at every read). Because the
 *     audience is that narrow, these send private sections, items and
 *     attachments as-is. Quality Review records the actor and whether closed
 *     session went out; the targeted reviews need the override below for a
 *     closed-session item.
 *
 * The other deliberate exception is an administrator override (some closed
 * sessions are real-estate or bargaining matters with no student data in them),
 * scoped to `canOverrideAiConsent` and always written to the disclosure log —
 * the same shape `resolve-consent.ts` uses for attachments.
 */
import { recordDisclosure, stampDisclosureDispatch } from "@/lib/disclosure-log";
import type { AiDispatch } from "@/ee";

/**
 * Who asked for an AI run, as it goes on the disclosure row. Durable workflows
 * have no request to read a user from, so the route (or the publish workflow's
 * own payload) hands this in; a row with no actor says only that content left,
 * not who sent it.
 */
export interface AiActor {
  userId: string;
  label: string;
}

/** The actor for a signed-in user, labeled the way every other disclosure row is. */
export function aiActorFor(user: { id: string; email?: string | null; name?: string | null }): AiActor {
  return { userId: user.id, label: user.email ?? user.name ?? user.id };
}

/** Drop closed-session sections. Rule 1. */
export function aiVisibleSections<T extends { isPrivate: boolean }>(sections: T[]): T[] {
  return sections.filter((s) => !s.isPrivate);
}

/** Drop closed-session items. Rule 2 — applies inside public sections too. */
export function aiVisibleItems<T extends { isPrivate: boolean }>(items: T[]): T[] {
  return items.filter((i) => !i.isPrivate);
}

/**
 * Drop closed-session attachments. Rule 3 — applies on public items too.
 *
 * A private attachment can sit on a public item (optics-only privacy, e.g. a
 * discipline packet filed under a routine agenda item), so item/section-level
 * filtering alone is not enough. Any path building a prompt out of an item's
 * attachments must filter through this before including a `fileName` or
 * `aiSummary`, the same way it filters sections and items above.
 *
 * Deliberate exceptions: the targeted item review workflows — Legal
 * (src/ee/workflows/legal-review.ts), Contract (contract-review.ts), and AI
 * Quality Review (src/ee/workflows/meeting-feedback.ts, since 2026-09); any
 * future kind under the same "Targeted AI reviews" tab should follow the same
 * rule — do NOT call this. They call `aiVisibleAttachmentsForTargetedReview`
 * below instead. The short version is that they are gated to superusers (the
 * reviews routes and Quality Review's routes both use `AI_REVIEW_ROLES`), so
 * there is no "public" for a private attachment to be kept from in the first
 * place, and `isPrivate` on an attachment often just means "board can see this,
 * public doesn't need to" rather than "closed session".
 *
 * The board-facing tools (item summary, podcast, phone briefing) do not call
 * this either: they build their view of an item with `redactBoardItem`, which
 * includes private attachments because the board can open them and keeps only
 * the per-attachment consent check.
 */
export function aiVisibleAttachments<T extends { isPrivate: boolean }>(
  attachments: T[]
): T[] {
  return attachments.filter((a) => !a.isPrivate);
}

/**
 * Attachments a targeted review may include — Legal, Contract, and AI Quality
 * Review (see the exception noted on `aiVisibleAttachments` above).
 * Deliberately NOT filtered by `isPrivate`: a targeted review's whole audience
 * is already superuser-gated, so there is no "public" a private attachment needs
 * keeping from. What still gates each attachment here is its own `aiConsent`:
 * attachment-summary.ts only ever writes `aiSummary` after checking
 * `aiConsent` was true, so filtering on "has an `aiSummary`" is filtering on
 * consent, not on privacy — an attachment nobody consented to send to the AI
 * vendor still has no summary and is still excluded here. Only the
 * isPrivate/visibility check is skipped, never the consent check.
 */
export function aiVisibleAttachmentsForTargetedReview<T extends { aiSummary: string | null }>(
  attachments: T[]
): T[] {
  return attachments.filter((a) => a.aiSummary);
}

/**
 * How a whole-agenda review (AI Quality Review) may see one attachment.
 *
 * `aiVisibleAttachmentsForTargetedReview` answers "may this go to the model",
 * and by dropping the rest it also makes them vanish — a reviewer asked whether
 * an item has supporting material then hears "none" about an item that has a
 * packet. Quality Review needs the difference between *absent* and *present but
 * withheld*, so it classifies instead of filtering:
 *
 *  - `shared`   — `aiSummary` exists (which is itself proof of consent, see
 *                 above) OR the uploader consented and no summary has been
 *                 written yet (ingestion pending, failed, or unreadable scan).
 *                 The filename and description may reach the model; the
 *                 summary is whatever exists.
 *  - `withheld` — no consent. Neither the filename nor the description leaves;
 *                 the caller may pass only non-identifying facts (that the
 *                 attachment exists, whether it has a description).
 *
 * Every attachment that `aiVisibleAttachmentsForTargetedReview` lets through is
 * `shared` here, so this never narrows what already went out.
 */
export function reviewAttachmentAccess(a: {
  aiConsent: boolean;
  aiSummary: string | null;
}): "shared" | "withheld" {
  return a.aiSummary || a.aiConsent ? "shared" : "withheld";
}

/**
 * Note that agenda prose went to the AI vendor.
 *
 * The attachment pipeline has written disclosure rows since it shipped; the
 * agenda-prose paths (summary, podcast, feedback, consent action, minutes) did
 * not, so a disclosure was both unconsented and invisible. Never throws —
 * `recordDisclosure` swallows its own failures.
 *
 * ── Why this writes before the send, and returns an id ──────────────
 *
 * Unlike the attachment paths, these callers log BEFORE the model call. That
 * ordering is deliberate: the disclosure is irreversible, so the row has to
 * exist even if generation then fails, and a row written only on success would
 * quietly omit exactly the calls someone later wants to ask about.
 *
 * The cost is that the model is not known yet — it is chosen inside the
 * provider layer, and for a multi-pass review there is more than one. So the
 * row is written now and completed later: keep the returned id, run the
 * generation inside `withAiDispatchTracking`, and hand both to
 * `stampAiSend` when it settles. See `stampDisclosureDispatch`.
 *
 * Pass `tenantId` from durable workflow steps and cron jobs, which have no
 * request headers for `getTenantDb()` to read.
 */
export async function recordAiSend(args: {
  meetingId: string;
  agendaItemId?: string | null;
  actorUserId?: string | null;
  actorLabel?: string | null;
  /** True only when an admin authorized closed-session content explicitly. */
  wasPrivate?: boolean;
  detail: string;
  tenantId?: string;
}): Promise<string | null> {
  return recordDisclosure({
    meetingId: args.meetingId,
    agendaItemId: args.agendaItemId ?? null,
    event: "ai_sent",
    aiConsent: true,
    actorUserId: args.actorUserId ?? null,
    actorLabel: args.actorLabel ?? null,
    wasPrivate: args.wasPrivate ?? false,
    detail: args.detail,
    tenantId: args.tenantId,
  });
}

/**
 * Complete a row from `recordAiSend` with the model the send actually used.
 *
 * Safe to call unconditionally, including from a `finally`: a null id (the
 * insert failed) or a null dispatch (nothing reached the vendor) is a no-op,
 * and it never throws. Calling it in a `finally` is the point — a generation
 * that reached the model and then failed still disclosed the content, and the
 * row should say which model it disclosed it to.
 */
export async function stampAiSend(
  rowId: string | null,
  dispatch: AiDispatch | null,
  tenantId?: string
): Promise<void> {
  await stampDisclosureDispatch(rowId, dispatch, tenantId);
}
