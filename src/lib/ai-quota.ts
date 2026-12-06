/**
 * Durable per-tenant daily cap on AI generation.
 *
 * Why this exists alongside the limiter in `proxy.ts`: that one keeps its
 * counters in a module-level Map, so on Vercel each serverless instance has
 * its own. A caller who spreads requests across cold instances is counted from
 * zero on each, which is an acceptable residual for ordinary request flooding
 * and not acceptable for AI routes, where every call spends money with a
 * provider. This counter lives in the tenant's own database, so it holds no
 * matter which instance serves the request.
 *
 * The two are complements, not substitutes: the proxy limiter bounds burst
 * rate per IP, this bounds total spend per district per day.
 *
 * Deliberately NOT a general-purpose rate limiter. It is a spend ceiling —
 * coarse, daily, per tenant — so a runaway script or a stolen session costs a
 * bounded amount rather than an unbounded one. Fine-grained fairness between
 * users inside a district is out of scope.
 */
import { NextResponse } from "next/server";
import { sql, lt } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantById, getTenantId } from "@/lib/tenant";
import { aiUsageCounters } from "@/lib/db/schema";
import { getTenantSetting } from "@/lib/settings";
import { AI_DAILY_REQUEST_LIMIT_DEFAULT, AI_DAILY_REQUEST_LIMIT_FREE } from "@/lib/constants";

/** All AI generation shares one bucket — the cap is about spend, not routes. */
export const AI_BUCKET = "ai";

export interface QuotaResult {
  allowed: boolean;
  /** Requests used today, including this one when `allowed` is true. */
  count: number;
  limit: number;
}

/** UTC calendar day as "YYYY-MM-DD". */
function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * The plan's say over a resolved limit: FREE is held to
 * AI_DAILY_REQUEST_LIMIT_FREE, including when the limit resolved to 0 (no
 * cap). Every other plan keeps the limit as resolved.
 */
export function capForPlan(limit: number, plan: string | null | undefined): number {
  if (plan !== "FREE") return limit;
  return limit === 0 ? AI_DAILY_REQUEST_LIMIT_FREE : Math.min(limit, AI_DAILY_REQUEST_LIMIT_FREE);
}

async function resolveLimit(tenantId: string): Promise<number> {
  const [raw, tenant] = await Promise.all([
    getTenantSetting("aiDailyRequestLimit", tenantId).catch(() => null),
    // Through the 60s registry cache. A failed read keeps the configured
    // limit rather than guessing a plan.
    getTenantById(tenantId).catch(() => null),
  ]);
  const parsed = raw === null ? NaN : Number.parseInt(raw, 10);
  const limit = !Number.isFinite(parsed) || parsed < 0 ? AI_DAILY_REQUEST_LIMIT_DEFAULT : parsed;
  return capForPlan(limit, tenant?.plan);
}

/**
 * Count AI requests against `tenantId`'s daily allowance — one per model call,
 * so an action that makes two calls (a Quality Review's two passes, an
 * attachment's description and then its summary) passes `units: 2` rather than
 * being charged as one.
 *
 * The increment and the read are a single atomic upsert, so two requests
 * arriving on different instances cannot both observe the pre-increment value
 * and slip past the cap together — which is the whole failure mode of the
 * in-memory limiter this is meant to backstop.
 *
 * Fails OPEN. A counter that cannot be read must not take the AI tools offline
 * for a whole district; the proxy limiter and the provider's own quota remain
 * underneath. The failure is logged so it is visible rather than silent.
 */
export async function consumeAiQuota(
  tenantId: string,
  bucket: string = AI_BUCKET,
  units: number = 1
): Promise<QuotaResult> {
  const limit = await resolveLimit(tenantId);
  // 0 disables the cap — an explicit escape hatch for a district that has
  // negotiated its own arrangement.
  if (limit === 0) return { allowed: true, count: 0, limit: 0 };

  try {
    const db = await getTenantDb(tenantId);
    // Built through drizzle rather than db.execute() with raw SQL: this app
    // runs on two drivers (neon-serverless and node-postgres, chosen per
    // connection string), and .returning() normalizes the result to a plain
    // array on both, whereas a raw execute() hands back driver-shaped output.
    const [row] = await db
      .insert(aiUsageCounters)
      .values({ day: today(), bucket, count: units })
      .onConflictDoUpdate({
        target: [aiUsageCounters.day, aiUsageCounters.bucket],
        set: {
          count: sql`${aiUsageCounters.count} + ${units}`,
          updatedAt: new Date(),
        },
      })
      .returning({ count: aiUsageCounters.count });

    const count = Number(row?.count ?? 0);
    return { allowed: count <= limit, count, limit };
  } catch (err) {
    console.error("[ai-quota] counter unavailable, allowing request:", err);
    return { allowed: true, count: 0, limit };
  }
}

/**
 * Route-boundary form of `consumeAiQuota`, shaped like `requireFeature()`:
 * returns a 429 `NextResponse` to hand straight back, or null to proceed.
 *
 * Call it AFTER the auth, plan, and feature checks — an unauthorized or
 * plan-locked request should not consume a district's allowance.
 */
export async function requireAiQuota(
  bucket: string = AI_BUCKET,
  units: number = 1
): Promise<NextResponse | null> {
  let tenantId: string | null = null;
  try {
    tenantId = await getTenantId();
  } catch {
    tenantId = null;
  }
  // No tenant context means no counter to charge. The route's own auth checks
  // are what stop an untenanted caller; this is not that gate.
  if (!tenantId) return null;

  const { allowed, limit } = await consumeAiQuota(tenantId, bucket, units);
  if (allowed) return null;

  return NextResponse.json(
    {
      error: `This district has reached its daily limit of ${limit} AI requests. It resets at midnight UTC.`,
    },
    { status: 429, headers: { "Retry-After": String(secondsUntilUtcMidnight()) } }
  );
}

function secondsUntilUtcMidnight(): number {
  const now = new Date();
  const midnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1
  );
  return Math.max(1, Math.ceil((midnight - now.getTime()) / 1000));
}

/**
 * How long a district's daily AI counters are kept. Only today's row is ever
 * read (the cap); the rest is a short history for answering "did this district
 * keep hitting its cap?". Spend reporting comes from the AI Gateway, not here.
 */
export const AI_USAGE_KEEP_DAYS = 90;

/**
 * Drop counters older than `keepDays`. Run daily for every district by
 * /api/cron/ai-usage-prune. Returns whether the delete succeeded; a failure is
 * logged, never thrown, so one district cannot stop the rest of the fleet.
 */
export async function pruneAiUsageCounters(
  tenantId: string,
  keepDays = AI_USAGE_KEEP_DAYS,
): Promise<boolean> {
  const cutoff = new Date(Date.now() - keepDays * 86_400_000).toISOString().slice(0, 10);
  try {
    const db = await getTenantDb(tenantId);
    // "YYYY-MM-DD" sorts lexicographically the same way it sorts
    // chronologically, so a plain string comparison is the right cutoff.
    await db.delete(aiUsageCounters).where(lt(aiUsageCounters.day, cutoff));
    return true;
  } catch (err) {
    console.error(`[ai-quota] prune failed for ${tenantId}:`, err);
    return false;
  }
}
