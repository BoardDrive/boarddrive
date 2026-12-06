import { MEMBERSHIP_CACHE_TTL_MS } from "@/lib/constants";
import type { Role } from "./types";

/**
 * Per-instance cache of resolved tenant membership.
 *
 * `resolveAuth()` answers one question authoritatively on every protected
 * request: does this user still have a row in this tenant's database, and what
 * role does it carry? Membership IS that row, so the only way to ask is a read
 * against the tenant DB — and with `poolQueryViaFetch`, that read is a real
 * HTTP round trip to Neon, sitting in front of the work the request came to do.
 *
 * It is paid far more often than "once per page". Every autosave PUT resolves
 * it, so an editing session spends dozens; a page that fans out to three API
 * routes spends three. Caching the answer for a window removes the last DB
 * round trip from the auth path entirely — `auth()` reads the JWT, the tenant
 * comes from a signed header, and the tenant registry lookup is already cached.
 *
 * THE TRADE-OFF, stated plainly: a user deleted or demoted keeps the access
 * their last resolution granted, on any instance holding it, for up to
 * MEMBERSHIP_CACHE_TTL_MS. This is a deliberate loosening of what
 * `resolveAuth()` was written to guarantee — see the ROLE_REFRESH_TTL_MS note
 * in constants.ts, which used to be able to say data access was revoked
 * immediately and no longer can.
 *
 * Three things bound it:
 *   - The TTL, which is the only guarantee. Serverless instances are also
 *     recycled well inside it, so the delay observed in practice is usually
 *     much shorter — but nothing may be built on that.
 *   - `evict()`, called by the routes that change or remove a user. It fixes
 *     the instance that served the change, which is a complete answer on a
 *     single-instance deployment and a partial one on Vercel. It is not a
 *     substitute for the TTL and cannot be: there is no cross-instance channel
 *     to invalidate through.
 *   - Only POSITIVE resolutions are stored. A refusal is never cached, so a
 *     user added (or re-added) to a district is never locked out by this.
 *
 * Tenant SUSPENSION deliberately does not run through here. `resolveAuth()`
 * checks it against the tenant registry on every call, before consulting this
 * cache, so suspending a district still takes effect on its own (60s) window
 * rather than this much longer one.
 */

export interface CachedMembership {
  id: string;
  name: string;
  email: string;
  role: Role;
  /**
   * `users.password_changed_at` (ms), so a session older than the last
   * password change is refused on a cache hit too. Null: never changed.
   */
  passwordChangedAt: number | null;
}

/**
 * Ceiling on entries, so a busy multi-tenant instance cannot grow this without
 * bound. Insertion order doubles as LRU order (delete + set on read), the same
 * shape the tenant pool cache uses.
 */
const MAX_ENTRIES = 1_000;

const cache = new Map<string, { user: CachedMembership; at: number }>();

const keyFor = (tenantId: string, userId: string) => `${tenantId}:${userId}`;

/** A membership resolved inside the TTL, or null to go and ask the database. */
export function getCachedMembership(
  tenantId: string,
  userId: string,
): CachedMembership | null {
  const key = keyFor(tenantId, userId);
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at >= MEMBERSHIP_CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  // Refresh recency so the cap evicts the genuinely idle.
  cache.delete(key);
  cache.set(key, entry);
  return entry.user;
}

/** Record a membership the tenant database just confirmed. */
export function setCachedMembership(
  tenantId: string,
  userId: string,
  user: CachedMembership,
): void {
  const key = keyFor(tenantId, userId);
  cache.delete(key);
  cache.set(key, { user, at: Date.now() });
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

/**
 * Drop one user's cached membership — call from any route that changes their
 * role, their identity, or their existence in a tenant. Only reaches the
 * instance that runs it; see the note above.
 */
export function evictCachedMembership(tenantId: string, userId: string): void {
  cache.delete(keyFor(tenantId, userId));
}

/** Test seam. */
export function resetMembershipCache(): void {
  cache.clear();
}

/** Test seam — entry count, for the size cap. */
export function membershipCacheSize(): number {
  return cache.size;
}
