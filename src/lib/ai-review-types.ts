// Mirrors src/ee/ai/feedback-shared.ts. Kept client-safe so neither the modal
// nor the context pulls in EE server modules.
export type FeedbackSeverity = "critical" | "warning" | "suggestion";
export type FeedbackCategory =
  | "missing_info"
  | "clarity"
  | "motion_missing"
  | "consent"
  | "compliance"
  | "follow_up"
  | "attachment_context"
  | "duplication"
  | "spelling"
  /**
   * Client-only: the panel's own "confirm the date, time and location" card,
   * built from the meeting row rather than by the model. The model's
   * validator in feedback-shared.ts does not accept it, so the model can
   * never emit a finding whose ack key collides with this one.
   */
  | "meeting_details";

/** The agenda-item text fields a spelling finding's `fix` can target.
 *  `aiSummary` is the hand-typed Private note; `itemSummary` is the
 *  AI-generated board summary. Keep in sync with FIXABLE_FIELDS in
 *  apply-ai-fix/route.ts — a field missing there is a fix button that 400s. */
export type FeedbackFixField =
  | "title"
  | "description"
  | "recommendedAction"
  | "aiSummary"
  | "itemSummary";

/** One correction within a field: the exact text to find and what to replace it with. */
export interface FeedbackFixEdit {
  find: string;
  replace: string;
}

export interface FeedbackFix {
  field: FeedbackFixField;
  /** Applied against the field's CURRENT value at click time — see apply-ai-fix. */
  edits: FeedbackFixEdit[];
}

export interface FeedbackFinding {
  id: string;
  severity: FeedbackSeverity;
  category: FeedbackCategory;
  scope: { sectionId?: string; itemId?: string };
  title: string;
  detail: string;
  suggestedFix?: string;
  /** Only ever set for category "spelling" scoped to one item. */
  fix?: FeedbackFix;
  /** Words in one item field the finding is about, for highlighting on the item page. */
  quote?: { field: FeedbackFixField; text: string };
}

export interface MeetingFeedback {
  summary: string;
  findings: FeedbackFinding[];
}

/** How a finding was resolved. See resolveFindingStatus() for what each one
    does to a matching finding on a later rerun. */
export type FeedbackResolution = "ignored" | "fixed";

/** A finding the district has reviewed and dealt with. Stored on the
    meeting_feedback row, outside the generated content, so it survives
    re-runs. */
export interface FeedbackAck {
  /** Stable key — see ackKeyForFinding(). Matches re-found findings across runs. */
  key: string;
  /** Title snapshot from the finding that was acknowledged (for display). */
  title: string;
  severity: FeedbackSeverity;
  acknowledgedAt: string;
  /**
   * Optional so every ack written before this field existed keeps working —
   * resolveFindingStatus() treats a missing resolution as "ignored", the
   * same suppress-forever behavior the single old Seen button always had.
   */
  resolution?: FeedbackResolution;
}

/**
 * Stable identity for a finding across regenerations. Finding ids are
 * per-run, but the (scope, category) pair re-identifies the same underlying
 * problem when the model re-reports it.
 *
 * The fix field is folded in too: a spelling finding is now scoped per
 * (item, field) rather than per item, so an item with typos in both its
 * title and its description produces two findings that would otherwise
 * collide on the same "itemId:spelling" key — acknowledging (or fixing) one
 * would silently swallow the other.
 */
export function ackKeyForFinding(
  f: Pick<FeedbackFinding, "category" | "scope" | "fix">
): string {
  const base = `${f.scope.itemId ?? f.scope.sectionId ?? "meeting"}:${f.category}`;
  return f.fix ? `${base}:${f.fix.field}` : base;
}

/**
 * What a finding's ack (if any) means for THIS review — "ignored", "fixed",
 * or "active" (no ack, or a stale one).
 *
 * "ignored" suppresses a matching finding forever, on every future
 * regeneration: a deliberate, permanent "I don't care about this." "fixed"
 * only suppresses it through the review it was marked on — if a LATER
 * regeneration reports the same (scope, category[, field]) again, that is
 * evidence the fix did not take, so the finding is treated as active again
 * rather than staying hidden behind a stale checkmark. The signal is
 * timing: an ack older than the review currently on screen belongs to a
 * prior run, so a "fixed" one no longer applies to what is showing now.
 */
export function resolveFindingStatus(
  finding: Pick<FeedbackFinding, "category" | "scope" | "fix">,
  acks: readonly FeedbackAck[],
  reviewGeneratedAt: string
): "ignored" | "fixed" | "active" {
  const key = ackKeyForFinding(finding);
  const ack = acks.find((a) => a.key === key);
  if (!ack) return "active";
  if ((ack.resolution ?? "ignored") === "ignored") return "ignored";
  return ack.acknowledgedAt >= reviewGeneratedAt ? "fixed" : "active";
}

/**
 * The meeting's own date, time and location, read live from the meeting row
 * when the review is loaded — not something the model checked. The panel
 * shows them first so the secretary confirms them by eye before publishing.
 */
export interface FeedbackMeetingDetails {
  date: string; // YYYY-MM-DD
  time: string;
  location: string;
}

export interface FeedbackResponse {
  meetingId: string;
  content: MeetingFeedback;
  acks: FeedbackAck[];
  model: string | null;
  generatedAt: string;
  /** Absent on payloads from before this field existed. */
  meeting?: FeedbackMeetingDetails | null;
}
