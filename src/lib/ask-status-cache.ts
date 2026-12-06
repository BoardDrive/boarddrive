/**
 * "May I ask about this file?" — the file viewer's Ask button answer, kept
 * for the life of the page.
 *
 * The viewer remounts per file, so without this every open — and every
 * previous/next back to a file already seen — waited on a round trip before
 * the button appeared. An answer is kept for a few minutes: long enough to
 * make flipping between an item's files instant, short enough that a switch
 * turned off in Settings stops drawing the button soon after. The button is
 * only a hint; POST /api/attachments/[id]/ask re-checks everything.
 *
 * Failures are not kept, so a dropped request is retried on the next open.
 * Concurrent lookups for one file share a single request.
 */

/** What the status check said; null means draw no Ask button. */
export type AskStatus = "available" | "no-consent" | null;

const TTL_MS = 5 * 60 * 1000;

const answers = new Map<string, { value: AskStatus; at: number }>();
const inFlight = new Map<string, Promise<AskStatus>>();

const keyFor = (prefix: string, attachmentId: string) => `${prefix}|${attachmentId}`;

/** A fresh cached answer, or undefined when there is none to show yet. */
export function peekAskStatus(prefix: string, attachmentId: string): AskStatus | undefined {
  const hit = answers.get(keyFor(prefix, attachmentId));
  if (!hit) return undefined;
  if (Date.now() - hit.at > TTL_MS) {
    answers.delete(keyFor(prefix, attachmentId));
    return undefined;
  }
  return hit.value;
}

/** The answer for one file: cached, already on its way, or asked now. */
export function readAskStatus(prefix: string, attachmentId: string): Promise<AskStatus> {
  const cached = peekAskStatus(prefix, attachmentId);
  if (cached !== undefined) return Promise.resolve(cached);
  const key = keyFor(prefix, attachmentId);
  const pending = inFlight.get(key);
  if (pending) return pending;

  const request = fetch(`${prefix}/api/attachments/${attachmentId}/ask/status`)
    .then((r) => (r.ok ? (r.json() as Promise<{ status?: string; reason?: string }>) : Promise.reject(r.status)))
    .then((data) => {
      const value: AskStatus =
        data.status === "available"
          ? "available"
          : data.status === "unavailable" && data.reason === "no-consent"
            ? "no-consent"
            : null;
      answers.set(key, { value, at: Date.now() });
      return value;
    })
    // No button, and nothing kept: the next open asks again.
    .catch((): AskStatus => null)
    .finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}

/** Tests only: forget every answer. */
export function clearAskStatusCache() {
  answers.clear();
  inFlight.clear();
}
