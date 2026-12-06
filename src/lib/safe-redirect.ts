/**
 * Is `value` a same-origin in-app path — one that cannot send the browser to
 * another site?
 *
 * Browsers delete tab, CR and LF from a URL before parsing it, so
 * "/\t/evil.example" (what `callbackUrl=/%09/evil.example` decodes to) is
 * "//evil.example" by the time it is followed. Rejecting control characters
 * and whitespace outright closes that whole class; the leading-slash checks
 * alone did not. The final test lets the URL parser have the last word: the
 * path must resolve against a throwaway origin to that same origin.
 */
const PROBE_ORIGIN = "http://same-origin.invalid";

export function isSameOriginPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value[0] !== "/") return false;
  // Control characters (tab/CR/LF are stripped by browsers) and whitespace.
  if (/[\s\x00-\x1f\x7f-\x9f]/.test(value)) return false;
  // "//host" and "/\host" are protocol-relative; browsers treat "\" as "/".
  if (value.length >= 2 && (value[1] === "/" || value[1] === "\\")) return false;
  try {
    return new URL(value, PROBE_ORIGIN).origin === PROBE_ORIGIN;
  } catch {
    return false;
  }
}

// Sanitize a user-supplied callbackUrl. Returns the input only if it is a
// same-origin path (see isSameOriginPath). Anything else falls back to the
// provided default.
export function safeCallbackPath(value: string | undefined | null, fallback = "/auth/redirect"): string {
  return isSameOriginPath(value) ? value : fallback;
}
