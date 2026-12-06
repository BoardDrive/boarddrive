/**
 * Keeping personal data out of the server log.
 *
 * A failed database query is the main way it got in. Drizzle's
 * `DrizzleQueryError` builds its message as "Failed query: <sql>\nparams: <values>",
 * so a bare `console.error("…", err)` after any failed write prints every bound
 * value — a member's name or email, a help question as typed, a note. The
 * driver's own error (`cause`) can add a `detail` line quoting the offending
 * value ("Key (email)=(a@b.org) already exists"). There are well over a hundred
 * such calls, and the next one written will do the same, so the filter lives
 * here, once, rather than at each call site.
 *
 * `installSafeConsole()` wraps `console.error` and `console.warn` so that an
 * argument that is a query error is replaced by a one-line summary: the SQL text
 * (placeholders, no values), how many parameters there were, and the driver's
 * SQLSTATE / constraint / table, which is what diagnoses the failure. Everything
 * else passes through untouched.
 */

type MaybeQueryError = Error & {
  query?: unknown;
  params?: unknown;
  cause?: unknown;
};

/** A Drizzle query error, recognised by shape so no import of drizzle is needed here. */
function isQueryError(value: unknown): value is MaybeQueryError {
  return (
    value instanceof Error &&
    typeof (value as MaybeQueryError).query === "string" &&
    "params" in value
  );
}

/** The driver's diagnostic fields, never its `detail` or `message` (both can quote values). */
function driverFacts(cause: unknown): string {
  if (!cause || typeof cause !== "object") return "";
  const c = cause as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["code", "severity", "schema", "table", "column", "constraint", "routine"]) {
    const v = c[key];
    if (typeof v === "string" && v) parts.push(`${key}=${v}`);
  }
  return parts.length ? ` [${parts.join(" ")}]` : "";
}

/** A one-line, value-free description of a failed query. */
export function summarizeQueryError(err: MaybeQueryError): string {
  const sql = String(err.query).replace(/\s+/g, " ").trim().slice(0, 240);
  const count = Array.isArray(err.params) ? err.params.length : 0;
  return `DrizzleQueryError: query failed (${count} parameter${count === 1 ? "" : "s"} withheld): ${sql}${driverFacts(err.cause)}`;
}

/** Replaces a query error with its summary; returns anything else unchanged. */
export function sanitizeLogArg<T>(arg: T): T | string {
  return isQueryError(arg) ? summarizeQueryError(arg) : arg;
}

/**
 * A message with digit runs that look like phone numbers masked. Carrier error
 * text often quotes the number it was given ("The 'To' number +15551234567 …").
 */
export function scrubNumbers(message: string): string {
  return message.replace(/[+(]?\d[\d\s().-]{5,}\d/g, "[number]");
}

const INSTALLED = Symbol.for("boarddrive.safeConsole");

type ConsoleLike = Pick<Console, "error" | "warn">;

/** Idempotent: installing twice (HMR, tests) does not stack wrappers. */
export function installSafeConsole(target: ConsoleLike = console): void {
  const t = target as ConsoleLike & { [INSTALLED]?: boolean };
  if (t[INSTALLED]) return;
  t[INSTALLED] = true;
  for (const method of ["error", "warn"] as const) {
    const original = t[method].bind(target);
    t[method] = (...args: unknown[]) => original(...args.map(sanitizeLogArg));
  }
}
