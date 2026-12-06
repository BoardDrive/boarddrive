/**
 * Best-effort brute-force protection for credential sign-in.
 *
 * The proxy's rate limiter only sees `/api/*` paths, but credential sign-in
 * runs through Next.js server actions (a POST to /login or /{slug}/login) and
 * the NextAuth credentials callback — neither of which the proxy limiter
 * covers. This in-memory sliding-window counter throttles failed attempts at
 * the authorize() boundary instead.
 *
 * Same caveat as the proxy limiter: the store is per-instance and resets on
 * cold start, so it is not cluster-wide accounting. Combined with bcrypt
 * cost-12 it makes online guessing of a single account from a single host
 * impractical; a durable shared store (Upstash/Vercel KV) would be required to
 * bound a distributed, IP-rotating attack.
 *
 * Keyed by IP+email so a single host can't brute-force one account, while a
 * victim can't be locked out by an attacker guessing their email from
 * elsewhere (the lock is scoped to the attacker's own IP+email bucket).
 */

interface FailureEntry {
  timestamps: number[];
  lockedUntil: number;
}

const WINDOW_MS = 15 * 60_000; // count failures over a 15-minute window
const MAX_FAILURES = 8; // failures within the window before lockout trips
const LOCKOUT_MS = 15 * 60_000; // how long the bucket stays locked once tripped

const store = new Map<string, FailureEntry>();
let lastCleanup = 0;

function cleanup(now: number): void {
  if (now - lastCleanup < WINDOW_MS) return;
  lastCleanup = now;
  for (const [k, e] of store) {
    e.timestamps = e.timestamps.filter((t) => now - t < WINDOW_MS);
    if (e.timestamps.length === 0 && e.lockedUntil <= now) store.delete(k);
  }
}

/** True if this IP+email bucket is currently locked out. Check before bcrypt. */
export function isLoginLocked(key: string): boolean {
  const e = store.get(key);
  return !!e && e.lockedUntil > Date.now();
}

/** Record a failed attempt; trips a lockout once MAX_FAILURES is reached. */
export function recordLoginFailure(key: string): void {
  const now = Date.now();
  cleanup(now);
  const e = store.get(key) ?? { timestamps: [], lockedUntil: 0 };
  e.timestamps = e.timestamps.filter((t) => now - t < WINDOW_MS);
  e.timestamps.push(now);
  if (e.timestamps.length >= MAX_FAILURES) {
    e.lockedUntil = now + LOCKOUT_MS;
    e.timestamps = [];
  }
  store.set(key, e);
}

/** Clear the bucket after a successful sign-in. */
export function clearLoginFailures(key: string): void {
  store.delete(key);
}

export function loginRateLimitKey(ip: string, email: string): string {
  return `${ip}:${email.toLowerCase()}`;
}

/**
 * Derive the client IP from platform-set headers (never the attacker-controlled
 * left-most X-Forwarded-For hop). Mirrors the proxy's IP derivation.
 */
export function clientIpFromHeaders(
  headers: { get(name: string): string | null }
): string {
  const realIp = headers.get("x-real-ip")?.trim();
  const xff = headers.get("x-forwarded-for");
  const fallback = xff
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .pop();
  return realIp || fallback || "unknown";
}
