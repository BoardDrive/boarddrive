/**
 * Connection-level failures worth one retry. These come from the socket dying
 * between requests — a Vercel instance thawing onto a connection Neon already
 * closed, or a compute that suspended underneath an open one. They are not
 * query errors: nothing about the statement is wrong.
 */
const TRANSIENT_CONNECTION_ERRORS = [
  "ECONNRESET",
  "Connection terminated unexpectedly",
  // Distinct from the line above, and the one production actually logged after
  // the first pass at this: pg raises it when connectionTimeoutMillis expires
  // while opening a connection, which is what a suspended Neon compute looks
  // like from the client side. Matching only "unexpectedly" missed every one.
  "Connection terminated due to connection timeout",
  "timeout exceeded when trying to connect",
  "terminating connection due to administrator command",
  "Client has encountered a connection error",
  "socket hang up",
  "ETIMEDOUT",
  // What the same failure looks like over Neon's HTTP path (poolQueryViaFetch,
  // below): "Error connecting to database: TypeError: fetch failed". None of
  // the socket-era shapes above match it, so once reads moved to HTTP every
  // dropped connection fell straight through — in production, the fleet-hash
  // SELECT on a fresh instance's first request.
  "fetch failed",
];

export function isTransientConnectionError(err: unknown): boolean {
  const msg =
    err instanceof Error ? `${err.message} ${(err as { code?: string }).code ?? ""}` : String(err);
  return TRANSIENT_CONNECTION_ERRORS.some((needle) => msg.includes(needle));
}
