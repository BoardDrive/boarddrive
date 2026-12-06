/**
 * What the AI Minute Maker page should say about the newest run, given the
 * output it is currently showing.
 *
 * The page renders the last COMPLETED run's minutes. Regenerating starts a new
 * job and returns immediately — the pipeline finishes minutes later, out of
 * band, and reports by email. So between "Generate again" and that email the
 * page is showing a run that has been superseded, and without this it says so
 * in exactly the wrong words: a green "AI minutes already generated" box over
 * the previous version, with no sign a new one is on the way. The reported
 * symptom was the honest reading of that screen — the email arrived and the
 * old generation was still there.
 *
 * Plain module, no server-only deps: the page that renders this is a client
 * component.
 */

/** Mirrors `jobStatusEnum` in the tenant schema, narrowed to what jobs report. */
export type AiGenerationStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";

/** The newest AUTO_MINUTES job for a meeting, whatever state it is in. */
export interface AiGenerationInfo {
  jobId: string;
  status: AiGenerationStatus;
  /** ISO 8601, from `jobs.createdAt`. */
  createdAt: string;
  errorMessage: string | null;
  /** `jobs.step` — the phase, and while writing the live counts. See
   *  src/lib/minutes-progress.ts. Absent from older responses. */
  step?: string | null;
  /** The request's source (audio, video, transcript, previous). */
  inputType?: string | null;
}

export type AiGenerationView =
  /** Newest run is the one on screen (or there is nothing at all). */
  | { state: "idle"; shouldPoll: false }
  /** First run for this meeting is still working — nothing to show yet. */
  | { state: "generating"; shouldPoll: true; startedAt: string; step: string | null; inputType: string | null }
  /** A newer run is working while the previous version stays on screen. */
  | { state: "regenerating"; shouldPoll: true; startedAt: string; step: string | null; inputType: string | null }
  /** Newest run failed; whatever is on screen is older than that attempt. */
  | { state: "failed"; shouldPoll: false; message: string | null };

/**
 * Decide the banner and whether the client should keep polling.
 *
 * `displayedJobId` is the job whose minutes are on screen — null when the page
 * has no output to show. A newest job that IS the displayed one is the normal
 * resting state and needs no banner.
 *
 * A newest job that is COMPLETED but not the displayed one resolves to `idle`
 * rather than to a "newer version available" nudge: the payload carrying this
 * status is fetched in the same response as the minutes themselves, and that
 * query already returns the most recently completed run, so the caller is
 * about to render the newer one anyway.
 */
export function describeAiGeneration(
  latest: AiGenerationInfo | null,
  displayedJobId: string | null
): AiGenerationView {
  if (!latest || latest.jobId === displayedJobId) {
    return { state: "idle", shouldPoll: false };
  }
  if (latest.status === "PENDING" || latest.status === "PROCESSING") {
    return {
      state: displayedJobId ? "regenerating" : "generating",
      shouldPoll: true,
      startedAt: latest.createdAt,
      step: latest.step ?? null,
      inputType: latest.inputType ?? null,
    };
  }
  if (latest.status === "FAILED") {
    return { state: "failed", shouldPoll: false, message: latest.errorMessage };
  }
  return { state: "idle", shouldPoll: false };
}

/**
 * How long to wait between polls while a run is in flight.
 *
 * Short enough for the status line under the loader to follow the run's
 * steps and counts. Affordable because the poll is `ai-notes?status=1`, which
 * reads one job row and returns no minutes; the full payload is fetched once,
 * when the run leaves PENDING/PROCESSING.
 */
export const AI_GENERATION_POLL_MS = 4_000;
