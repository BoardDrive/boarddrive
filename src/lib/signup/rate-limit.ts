/**
 * Signup throttling.
 *
 * Self-serve signup is the one public surface in this codebase where an
 * anonymous request causes a Neon PROJECT to be created. The cost of an
 * unthrottled loop here is not a slow page — it is a fleet of real databases
 * and a Neon bill, so a brake ships with the feature rather than after it.
 *
 * Same caveat as src/lib/login-rate-limit.ts: the store is per-instance and
 * resets on cold start, so this is not cluster-wide accounting. It bounds a
 * single host hammering the endpoint. The durable brakes are the ones that
 * survive a restart because they live in the database — the domain claim
 * (one district per email domain) and the FREE fleet ceiling — and those are
 * what actually cap the damage.
 */

interface Bucket {
  timestamps: number[];
}

const store = new Map<string, Bucket>();
let lastCleanup = 0;

export interface SignupLimit {
  windowMs: number;
  max: number;
}

/** Google round trips and slug checks — cheap, but not free. */
export const SIGNUP_ATTEMPT_LIMIT: SignupLimit = { windowMs: 15 * 60_000, max: 20 };
/** Provisioning. Each one creates a Neon project; nobody needs three an hour. */
export const SIGNUP_PROVISION_LIMIT: SignupLimit = { windowMs: 60 * 60_000, max: 3 };

function cleanup(now: number, windowMs: number): void {
  if (now - lastCleanup < windowMs) return;
  lastCleanup = now;
  for (const [k, b] of store) {
    b.timestamps = b.timestamps.filter((t) => now - t < windowMs);
    if (b.timestamps.length === 0) store.delete(k);
  }
}

/**
 * Record an attempt and report whether the caller is over its allowance.
 *
 * Counting on the way in rather than only on failure: a successful signup is
 * exactly the expensive case, so it has to count against the limit too.
 */
export function signupRateLimited(key: string, limit: SignupLimit): boolean {
  const now = Date.now();
  cleanup(now, limit.windowMs);
  const bucket = store.get(key) ?? { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((t) => now - t < limit.windowMs);
  bucket.timestamps.push(now);
  store.set(key, bucket);
  return bucket.timestamps.length > limit.max;
}

/**
 * The client IP, derived from headers the platform sets rather than ones the
 * client controls.
 *
 * The left-most X-Forwarded-For value is attacker-controlled (a forged first
 * hop), so keying on it lets an attacker rotate a fake IP per request and
 * never trip the limiter. Prefer x-real-ip, and fall back to the LAST XFF hop
 * — the value the proxy itself appended. Mirrors src/proxy.ts.
 */
export function clientIp(headers: Headers): string {
  const realIp = headers.get("x-real-ip")?.trim();
  const xff = headers.get("x-forwarded-for");
  const fallback = xff
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .pop();
  return realIp || fallback || "unknown";
}

/** Test seam — the store is module state and would otherwise leak between tests. */
export function resetSignupRateLimits(): void {
  store.clear();
  lastCleanup = 0;
}
