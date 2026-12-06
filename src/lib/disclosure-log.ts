import { getTenantDb } from "@/lib/db/tenant-db";
import { eq, sql } from "drizzle-orm";
import { disclosureLog } from "@/lib/db/schema";
import type { AiDispatch, PiiDetail } from "@/ee";

export type DisclosureEvent =
  | "consent_granted"
  | "consent_declined"
  | "consent_override"
  | "ai_sent"
  | "redaction_failed";

export interface DisclosureRecord {
  attachmentId?: string | null;
  meetingId?: string | null;
  agendaItemId?: string | null;
  event: DisclosureEvent;
  aiConsent: boolean;
  /** Who performed the action — uploaded the file, answered the questions. */
  actorUserId?: string | null;
  /** Actor email or name, captured now so the row stays readable later. */
  actorLabel?: string | null;
  /** Set only on consent_override — who authorized AI on closed-session content. */
  overrideByUserId?: string | null;
  /** Privacy state at the time of the event, not as it stands now. */
  wasPrivate?: boolean;
  /**
   * Which vendor and model the content actually went to, from
   * `withAiTracking` / `withAiDispatchTracking`. Null when nothing was sent —
   * a declined upload, or a file with no extractable text. Prefer passing
   * `dispatch` over setting these two by hand: the tracked value is the one
   * the provider layer dispatched with, and a hand-written one is a guess.
   */
  provider?: string | null;
  model?: string | null;
  /** Convenience for the above pair; a null dispatch leaves both null. */
  dispatch?: AiDispatch | null;
  piiCounts?: PiiDetail | null;
  detail?: string | null;
  /**
   * Required from durable workflow steps and cron jobs, which have no request
   * context for getTenantDb() to read headers from.
   */
  tenantId?: string;
}

/**
 * Append a row to the tenant's disclosure log.
 *
 * Never throws. An audit write failing must not fail an upload — losing a log
 * row is bad, but rejecting a user's file because logging broke is worse, and
 * the alternative (an upload that half-succeeded) is worse still.
 *
 * Returns the new row's id, or null if the write failed. Callers that log
 * BEFORE the model call — the agenda-prose paths, which log first because the
 * disclosure is irreversible and the row has to exist even if generation dies
 * — keep the id and hand it to `stampDisclosureDispatch` once the send has
 * happened and the model is known.
 */
export async function recordDisclosure(record: DisclosureRecord): Promise<string | null> {
  try {
    const db = await getTenantDb(record.tenantId);
    const [row] = await db.insert(disclosureLog).values({
      attachmentId: record.attachmentId ?? null,
      meetingId: record.meetingId ?? null,
      agendaItemId: record.agendaItemId ?? null,
      event: record.event,
      aiConsent: record.aiConsent,
      actorUserId: record.actorUserId ?? null,
      actorLabel: record.actorLabel ?? null,
      overrideByUserId: record.overrideByUserId ?? null,
      wasPrivate: record.wasPrivate ?? false,
      provider: record.provider ?? record.dispatch?.provider ?? null,
      model: record.model ?? record.dispatch?.model ?? null,
      piiCounts:
        record.piiCounts && Object.keys(record.piiCounts).length > 0 ? record.piiCounts : null,
      detail: record.detail ?? null,
    }).returning({ id: disclosureLog.id });
    return row?.id ?? null;
  } catch (err) {
    console.error("[disclosure-log] failed to record disclosure (continuing):", err);
    return null;
  }
}

/**
 * Fill in the provider and model on a row written before the send.
 *
 * A no-op when there is no row (the insert failed) or no dispatch (nothing
 * reached the vendor — the generation failed before the request went out).
 * The row stands either way: "we were about to send this" is the fact the
 * pre-send write exists to preserve, and an empty model column says truthfully
 * that nothing left rather than guessing at one that might have.
 *
 * Never throws, for the same reason `recordDisclosure` doesn't.
 */
export async function stampDisclosureDispatch(
  rowId: string | null,
  dispatch: AiDispatch | null,
  tenantId?: string
): Promise<void> {
  if (!rowId || !dispatch) return;
  try {
    const db = await getTenantDb(tenantId);
    await db
      .update(disclosureLog)
      .set({ provider: dispatch.provider, model: dispatch.model })
      .where(eq(disclosureLog.id, rowId));
  } catch (err) {
    console.error("[disclosure-log] failed to stamp dispatch (continuing):", err);
  }
}

/** Matches `disclosure_log.model`. */
const MODEL_COLUMN_LIMIT = 100;

/**
 * Add the models of one dispatch to a row that several durable steps stamp in
 * turn — a job that makes its model calls across many steps and may run them
 * concurrently, where no single scope sees every call.
 *
 * One UPDATE per model, with the "already listed?" test and the append done in
 * SQL, so two steps finishing at once cannot overwrite each other's model
 * (a read-modify-write here would). Never throws, like `stampDisclosureDispatch`.
 */
export async function addDisclosureModels(
  rowId: string | null,
  dispatch: AiDispatch | null,
  tenantId?: string
): Promise<void> {
  if (!rowId || !dispatch) return;
  try {
    const db = await getTenantDb(tenantId);
    for (const name of dispatch.model.split(",").map((m) => m.trim()).filter(Boolean)) {
      await db
        .update(disclosureLog)
        .set({
          provider: dispatch.provider,
          model: sql`CASE
            WHEN ${disclosureLog.model} IS NULL OR ${disclosureLog.model} = '' THEN ${name}
            WHEN strpos(', ' || ${disclosureLog.model} || ', ', ', ' || ${name} || ', ') > 0
              THEN ${disclosureLog.model}
            ELSE left(${disclosureLog.model} || ', ' || ${name}, ${MODEL_COLUMN_LIMIT})
          END`,
        })
        .where(eq(disclosureLog.id, rowId));
    }
  } catch (err) {
    console.error("[disclosure-log] failed to add models (continuing):", err);
  }
}
