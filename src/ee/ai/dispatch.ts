/**
 * What the provider layer actually sent, captured where it is sent.
 *
 * `disclosureLog` has carried `provider` and `model` columns since it shipped
 * and nothing populated them, so the audit trail could answer "was this
 * disclosed, and when" but not "to which model". This module closes that.
 *
 * ── Why an ambient channel and not a feature → model lookup ─────────
 *
 * The obvious cheaper fix is a `Record<AiFeature, "full" | "lite">` map that
 * the disclosure caller reads to work out which model the call *would* use.
 * That is wrong here, and provably so: two features do not have a static tier.
 * `generateMeetingFeedback` runs its passes concurrently on DIFFERENT models
 * (`pass.model === "lite" ? modelLite : modelName`), and
 * `completePolicyPrompt` takes its tier from the caller's request. A static map
 * would record one model for a call that used two, and a guess for the policy
 * features. It would also be a second copy of a decision that already lives at
 * each call site — free to drift, silently, in exactly the direction that makes
 * an audit record lie.
 *
 * So the value logged is the value sent: `noteAiDispatch()` is called at the
 * point the model name is handed to the SDK, and never anywhere else.
 *
 * ── Shape ───────────────────────────────────────────────────────────
 *
 * Same idiom as `withPiiTracking` in ./redact.ts — an AsyncLocalStorage scope
 * a caller opens around an AI operation, collecting facts from nested calls it
 * cannot otherwise see. Outside a scope `noteAiDispatch` is a no-op, so the
 * provider layer never has to know whether anyone is listening.
 *
 * Distinct models are collected in dispatch order rather than last-write-wins,
 * because "this review ran on both Sonnet and Haiku" is the true answer for a
 * multi-pass operation and picking either one alone is not.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { withPiiTracking, type PiiCounts, type PiiDetail } from "@/lib/privacy/redact";

/**
 * There is exactly one provider, enforced in ./openai-compat.ts rather than
 * chosen by configuration. Recorded on the row anyway: the column's job is to
 * say what was true on that date, and "it has always been one vendor" is a
 * claim the log should be able to support rather than assume.
 */
export const AI_PROVIDER = "vercel-ai-gateway";

/** Matches `disclosure_log.model` — a free-text platform setting feeds it. */
const MODEL_COLUMN_LIMIT = 100;

export interface AiDispatch {
  provider: string;
  /** Every distinct model used in the scope, comma-joined in dispatch order. */
  model: string;
}

const dispatchContext = new AsyncLocalStorage<Set<string>>();

/**
 * Record that `model` was handed to the provider.
 *
 * Called at dispatch, BEFORE the response is awaited, so a call that reaches
 * the vendor and then fails still reports the model it reached it with — the
 * content left the building either way, and that is what the row is about.
 */
export function noteAiDispatch(model: string): void {
  const models = dispatchContext.getStore();
  if (!models || !model) return;
  models.add(model);
}

/** Join distinct models for storage, never exceeding the column. */
function toDispatch(models: Set<string>): AiDispatch | null {
  if (models.size === 0) return null;
  const joined = [...models].join(", ");
  return {
    provider: AI_PROVIDER,
    model: joined.length > MODEL_COLUMN_LIMIT ? `${joined.slice(0, MODEL_COLUMN_LIMIT - 1)}…` : joined,
  };
}

/**
 * Run `fn`, reporting which models it dispatched to.
 *
 * `dispatch` is null when nothing was sent — a declined upload, a skipped file
 * with no extractable text, a call that failed before reaching the provider.
 * That is a meaningful answer, not a missing one: it is how a disclosure row
 * says "logged, and nothing left".
 */
export async function withAiDispatchTracking<T>(
  fn: () => Promise<T>
): Promise<{ result: T; dispatch: AiDispatch | null }> {
  const models = new Set<string>();
  const result = await dispatchContext.run(models, fn);
  return { result, dispatch: toDispatch(models) };
}

/**
 * Run `fn`, handing the dispatch to `onSettled` whether it succeeds or throws,
 * then let the result or the error through unchanged.
 *
 * This is the shape the agenda-prose callers need. Their disclosure row is
 * written BEFORE the send (see `recordAiSend`), so the row exists no matter
 * what happens next — and a generation that reached the vendor and then failed
 * still disclosed the content. `withAiDispatchTracking` cannot serve them:
 * when `fn` rejects it rejects too, and the model is lost in exactly the case
 * where the row most needs completing.
 *
 * `onSettled` runs inside the scope and must not throw; the stamp helpers it
 * is meant for already swallow their own failures.
 */
export async function trackAiDispatch<T>(
  fn: () => Promise<T>,
  onSettled: (dispatch: AiDispatch | null) => void | Promise<void>
): Promise<T> {
  const models = new Set<string>();
  return dispatchContext.run(models, async () => {
    try {
      return await fn();
    } finally {
      await onSettled(toDispatch(models));
    }
  });
}

/**
 * The wrapper disclosure-writing callers want: redaction counts and dispatched
 * models from one pass, since every one of them needs both on the same row.
 *
 * Composed rather than merged so `withPiiTracking` keeps its own meaning for
 * callers that only surface PII counts to the uploader's browser.
 */
export async function withAiTracking<T>(
  fn: () => Promise<T>
): Promise<{ result: T; counts: PiiCounts; detail: PiiDetail; dispatch: AiDispatch | null }> {
  const models = new Set<string>();
  const tracked = await dispatchContext.run(models, () => withPiiTracking(fn));
  return { ...tracked, dispatch: toDispatch(models) };
}
