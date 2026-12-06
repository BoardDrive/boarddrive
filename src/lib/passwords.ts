/**
 * Rules for passwords a person or an admin types in BoardDrive (client-safe;
 * no hashing here — that stays on the server).
 *
 * bcrypt reads only the first 72 bytes of its input, so a longer password
 * would silently match anything sharing those 72 bytes. It is refused rather
 * than truncated.
 */
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_BYTES = 72;

/** An error message for an unacceptable new password, or null when it is fine. */
export function newPasswordProblem(password: unknown): string | null {
  if (typeof password !== "string" || password.length === 0) {
    return "Enter a password.";
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) {
    return `Use at most ${MAX_PASSWORD_BYTES} characters.`;
  }
  if (password.trim().length === 0) {
    return "A password can't be only spaces.";
  }
  return null;
}

/**
 * Was this session started before the account's password last changed?
 *
 * Changing or resetting a password stamps `users.password_changed_at`; every
 * session that began earlier — the old password's, but also Google and
 * emailed-link sessions — is then refused. A token from before sessions
 * recorded their start (`signedInAt` absent) counts as older than any change.
 */
export function sessionPredatesPasswordChange(
  signedInAt: number | null | undefined,
  passwordChangedAt: Date | number | null | undefined
): boolean {
  if (passwordChangedAt == null) return false;
  const changed = typeof passwordChangedAt === "number" ? passwordChangedAt : passwordChangedAt.getTime();
  return (signedInAt ?? 0) < changed;
}
