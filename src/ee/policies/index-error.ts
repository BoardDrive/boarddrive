/**
 * Indexing error shapes, deliberately in a leaf module with NO imports.
 *
 * `policyIndexWorkflow` calls `displayableIndexError` directly in its
 * `"use workflow"` body — outside any `"use step"` — and a workflow body is
 * bundled for an environment with no Node.js built-ins. Anything it reaches
 * comes with it, so importing this from `run-policy-index.ts` (which pulls in
 * Drive, `stream`, and the pg driver) fails the build with
 * `workflow-node-module-error`. Keeping these two declarations dependency-free
 * is what lets both the workflow and the step code share them.
 */

/**
 * An indexing failure whose message is written for the admin reading it in
 * Settings → Library, and is safe to display.
 *
 * Everything else — a Voyage 4xx with its response body, a Drive stack, a
 * Postgres error naming columns — is replaced with a generic line by
 * `displayableIndexError`. Those belong in the server log, not in a UI field.
 */
export class PolicyIndexError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyIndexError";
  }
}

/** The message to store on the document row for a failed index. */
export function displayableIndexError(err: unknown): string {
  if (err instanceof PolicyIndexError) return err.message.slice(0, 1000);
  return "Indexing failed. Check the file opens as a normal PDF, then try Reindex. If it keeps failing, contact support.";
}
