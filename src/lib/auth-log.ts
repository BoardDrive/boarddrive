/**
 * One structured JSON line per sign-in outcome, so a failed or refused login
 * can be answered from the logs ("did Jane's link expire, or is she not a
 * member?") instead of guessed at.
 *
 * Carries the full lowercased email (approved by the owner). Never pass a
 * token or a callback URL in: this module has no field for either, and the
 * callers must not smuggle one into `reason`.
 */

export type AuthLogEvent = "login" | "magic_link_self_send" | "impersonation_start";
export type AuthLogOutcome = "success" | "failure" | "denied";

export interface AuthLogEntry {
  event: AuthLogEvent;
  outcome: AuthLogOutcome;
  reason?: string;
  provider?: string;
  tenant?: string | null;
  /** An address Auth.js resolved (a member, or the session's user). */
  email?: string | null;
  /** An address taken from an unverified request, e.g. a link's `email` param. */
  claimedEmail?: string | null;
  alreadySignedIn?: boolean;
  /** Impersonation only: `email` is the actor's, these name who they became. */
  actorId?: string;
  actorRole?: string;
  targetId?: string;
  targetRole?: string | null;
  targetEmail?: string | null;
  tenantId?: string;
}

type Level = "info" | "warn" | "error";

export function logAuthEvent(entry: AuthLogEntry, level?: Level): void {
  const lvl: Level = level ?? (entry.outcome === "success" ? "info" : "warn");
  const { email, claimedEmail, targetEmail, ...rest } = entry;
  const normalizedEmail = email?.trim().toLowerCase();
  const normalizedClaimed = claimedEmail?.trim().toLowerCase();
  const normalizedTarget = targetEmail?.trim().toLowerCase();
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level: lvl,
    ...rest,
    ...(normalizedEmail ? { email: normalizedEmail } : {}),
    ...(normalizedClaimed ? { claimedEmail: normalizedClaimed } : {}),
    ...(normalizedTarget ? { targetEmail: normalizedTarget } : {}),
  });
  if (lvl === "error") console.error(line);
  else if (lvl === "warn") console.warn(line);
  else console.log(line);
}

/**
 * True for the `AccessDenied` Auth.js raises when our `signIn` callback
 * returned false. Every such refusal goes through `deny()` in `auth.ts`,
 * which has already written a `denied` line with the reason, so the
 * logger hook need not repeat it as an error. An `AccessDenied` carrying a
 * cause is different: the callback threw (a failed query, say), and that
 * stays an error.
 */
export function isLoggedSignInRefusal(error: unknown): boolean {
  const err = error as { type?: string; cause?: { err?: unknown } } | null;
  return err?.type === "AccessDenied" && !err.cause?.err;
}
