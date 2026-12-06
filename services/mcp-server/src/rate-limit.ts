/**
 * Per-token sliding window. One instance, in memory: it bounds a runaway
 * assistant loop, not the fleet. The app's own rate limiter and the district's
 * data volume are the real ceilings.
 */
export function createRateLimiter(maxPerWindow: number, windowMs = 60_000) {
  const hits = new Map<string, number[]>();

  return {
    allow(key: string, now = Date.now()): boolean {
      const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= maxPerWindow) {
        hits.set(key, recent);
        return false;
      }
      recent.push(now);
      hits.set(key, recent);
      // Keep the map from growing with tokens that went quiet.
      if (hits.size > 10_000) {
        for (const [k, ts] of hits) if (!ts.some((t) => now - t < windowMs)) hits.delete(k);
      }
      return true;
    },
  };
}
