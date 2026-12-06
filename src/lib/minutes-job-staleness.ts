/**
 * When an in-flight AUTO_MINUTES job can be declared dead.
 *
 * A single-pass minutes run lives inside one serverless invocation (`after()`
 * in /api/meetings/[id]/generate-minutes, `maxDuration = 800`). If that
 * invocation is killed — out of memory, a deploy mid-run — nothing is left to
 * write FAILED, and the row stays PROCESSING. The pipeline sweeps such rows
 * when the district's NEXT run starts, but until then every reader trusted the
 * row: the minutes page showed "generating" and kept polling, for days.
 *
 * So readers apply the same rule the sweep does and report an over-age job as
 * failed without waiting for it. Durable segmented runs are exempt: they are
 * not bound to one invocation, can legitimately run longer, and write their own
 * terminal status.
 *
 * Plain module, no server-only deps — the rule is shared by API routes and
 * the pipeline.
 */

/** Keep in sync with `maxDuration` in the generate-minutes route. */
const SINGLE_PASS_FUNCTION_BUDGET_MS = 800_000;
const GRACE_MS = 120_000;

/** A single-pass job older than one whole invocation plus slack cannot still be running. */
export const MINUTES_JOB_ABANDONED_AFTER_MS = SINGLE_PASS_FUNCTION_BUDGET_MS + GRACE_MS;

export const ABANDONED_MINUTES_JOB_MESSAGE =
  "Processing stopped unexpectedly and the job never reported a result. Please run AI Minute Maker again.";

/** Who drives a job row to its terminal state, recorded in `jobs.payload.runner`. */
export type MinutesJobRunner = "single-pass" | "segmented";

/**
 * The runner a job's payload names. Rows written before the field existed
 * have none and are treated as single-pass — the rule the sweep has always
 * applied to them.
 */
export function minutesJobRunner(payload: string | null | undefined): MinutesJobRunner {
  if (!payload) return "single-pass";
  try {
    const parsed = JSON.parse(payload) as { runner?: unknown };
    return parsed.runner === "segmented" ? "segmented" : "single-pass";
  } catch {
    return "single-pass";
  }
}

export function isAbandonedMinutesJob(
  job: { status: string; createdAt: Date; payload: string | null | undefined },
  now: Date = new Date()
): boolean {
  if (job.status !== "PENDING" && job.status !== "PROCESSING") return false;
  if (minutesJobRunner(job.payload) === "segmented") return false;
  return now.getTime() - job.createdAt.getTime() > MINUTES_JOB_ABANDONED_AFTER_MS;
}
