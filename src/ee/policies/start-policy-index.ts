/**
 * Start policy manual indexing — Workflow on Vercel, inline in local dev.
 *
 * Vercel Workflow's queue consumer does not run under `next dev`, so
 * `start(policyIndexWorkflow)` would leave documents stuck at PENDING forever.
 * Local dev runs the same indexing logic in a background promise instead.
 */
import { start } from "workflow/api";
import { policyIndexWorkflow } from "../workflows/policy-index";
import { runPolicyIndex, type PolicyIndexPayload } from "@/ee/policies/run-policy-index";

export function shouldRunPolicyIndexInline(): boolean {
  return process.env.NODE_ENV === "development" && !process.env.VERCEL;
}

/**
 * Queue indexing for a registered policy document. Returns once the job is
 * handed off — not when indexing finishes.
 */
export async function startPolicyIndex(payload: PolicyIndexPayload): Promise<void> {
  if (shouldRunPolicyIndexInline()) {
    void runPolicyIndex(payload).catch((err) => {
      console.error("[startPolicyIndex] inline indexing failed:", err);
    });
    return;
  }
  await start(policyIndexWorkflow, [payload]);
}
