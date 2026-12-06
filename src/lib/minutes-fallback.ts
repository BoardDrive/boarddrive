/**
 * Why a district that chose "three versions per item" got one.
 *
 * The segmented run falls back to the single-pass pipeline when it cannot
 * place the agenda in the recording (src/ee/workflows/segmented-minutes.ts).
 * The fallback is deliberate, but it used to be silent: the setting said
 * three, the drawer showed one, and nothing said why.
 *
 * The workflow records the alignment's failure reason on the job payload as
 * `segmentedFallback`. It is a separate key from `runner`, which must stay
 * "segmented": the abandoned-job rule keys on it (src/ee/minutes/pipeline.ts,
 * src/lib/minutes-job-staleness.ts).
 *
 * Plain module, no server-only imports: the drawer renders the notice and the
 * workflow writes the reason, from the same definition.
 */

/** The `jobs.payload` JSON key the workflow writes. */
export const SEGMENTED_FALLBACK_KEY = "segmentedFallback";

/** `segmentedFallback` from a job's payload (JSON text), or null. */
export function readSegmentedFallback(payload: string | null | undefined): string | null {
  if (!payload) return null;
  try {
    const value = (JSON.parse(payload) as Record<string, unknown>)[SEGMENTED_FALLBACK_KEY];
    return typeof value === "string" && value ? value : null;
  } catch {
    return null;
  }
}

/** The sentence shown beside a run that fell back, for the reason recorded. */
export function segmentedFallbackNotice(reason: string): string {
  if (reason === "no-timestamps") {
    return (
      "This transcript has no timestamps, so the agenda could not be matched to it and each item " +
      "has one version instead of three. A caption file (.vtt or .srt), an audio recording or a YouTube link gives three."
    );
  }
  return (
    "The agenda could not be matched to the recording reliably, so each item has one version " +
    "instead of three. Generating again may work."
  );
}
