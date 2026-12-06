/**
 * Ambient attribution for AI provider calls.
 *
 * Every model call is billed, and the bill has to be answerable per district.
 * On the request path `getTenantContext()` already answers "whose call is
 * this?" from the proxy headers, so nothing extra is needed there.
 *
 * A durable workflow step has no request context. That is the same gap that
 * used to make `getPrompt()` silently serve the built-in default instead of the
 * district's customized prompt (see the comments in
 * `src/ee/workflows/attachment-summary.ts`), and it is why those callers
 * already thread `tenantId` explicitly for prompts and for the DB handle. This
 * module is the third member of that set: it carries the same fact to the AI
 * provider so a workflow's spend lands on the right district instead of
 * disappearing into an unattributed bucket.
 *
 * Deliberately minimal. Only the tenant id and how the call was triggered are
 * carried; slug and plan are looked up from the registry at send time (cached
 * 60s) rather than captured here, so a long-running workflow cannot report a
 * plan that changed underneath it.
 *
 * Node runtime only — every AI route in this app already declares
 * `runtime = "nodejs"`, which is what makes AsyncLocalStorage available.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** How the call reached the provider. Distinguishes retried workflow spend
 *  from interactive spend when reading the gateway's usage report. */
export type AiTrigger = "request" | "workflow";

export interface AiUsageContext {
  tenantId: string;
  trigger: AiTrigger;
}

const storage = new AsyncLocalStorage<AiUsageContext>();

/**
 * Run `fn` with AI calls attributed to `tenantId`.
 *
 * Wrap the smallest scope that contains the model call. For durable workflows
 * that means inside the `"use step"` function — a context established outside
 * the step does not survive a suspension boundary, exactly as a cached DB
 * handle or credential does not.
 */
export function runWithAiUsageContext<T>(
  context: AiUsageContext,
  fn: () => Promise<T>
): Promise<T> {
  return storage.run(context, fn);
}

/** The active context, or undefined on the request path (where the tenant is
 *  resolved from headers instead). */
export function getAiUsageContext(): AiUsageContext | undefined {
  return storage.getStore();
}
