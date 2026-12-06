/**
 * GET /api/platform/services-status — one row per paid vendor this
 * deployment depends on (src/lib/platform/service-registry.ts), each with a
 * live/configured check where one exists (src/lib/platform/service-checks.ts)
 * or a "when did an admin last look at this" staleness read for the vendors
 * with no API to check at all.
 *
 * POST — mark a manual/configured-tier service reviewed, or set/clear a
 * monthly budget on a service that reports a real dollar figure (Neon, the AI
 * Gateway). Both write through service-tracking.ts and bust the cache below.
 *
 * Platform-admin only, mirroring /api/platform/ai-usage and /api/platform/db-usage.
 */
import { NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { requireRole } from "@/lib/api-auth";
import { SERVICE_REGISTRY } from "@/lib/platform/service-registry";
import { runLiveCheck, LIVE_CHECKS, type ServiceCheckResult } from "@/lib/platform/service-checks";
import {
  getServiceTracking,
  markServiceReviewed,
  setServiceBudget,
  daysSince,
  STALE_REVIEW_DAYS,
  type ServiceTracking,
} from "@/lib/platform/service-tracking";


/** Vendor pings are cheap but no reason to re-run them on every page view. */
const CACHE_TTL_MS = 10 * 60 * 1000;

interface ServiceStatusRow {
  id: string;
  label: string;
  description: string;
  checkKind: "live" | "configured" | "manual";
  dashboardUrl?: string;
  health: "ok" | "warning" | "error" | "unknown";
  detail: string;
  metric?: { label: string; value: string };
  lastReviewedAt?: string;
  reviewStaleDays: number | null;
  monthlyBudgetUsd?: number;
}

let cache: { rows: ServiceStatusRow[]; expiresAt: number } | null = null;

function manualRow(id: string, tracking: ServiceTracking): { health: ServiceStatusRow["health"]; detail: string } {
  const reviewedAt = tracking[id]?.lastReviewedAt;
  const days = daysSince(reviewedAt);
  if (!reviewedAt) {
    return { health: "warning", detail: "Never marked reviewed — no automated check exists for this vendor." };
  }
  if (days !== null && days > STALE_REVIEW_DAYS) {
    return {
      health: "warning",
      detail: `Reviewed ${days} day(s) ago — that's over ${STALE_REVIEW_DAYS} days, worth a fresh look at the vendor dashboard.`,
    };
  }
  return { health: "ok", detail: `Reviewed ${days} day(s) ago.` };
}

function applyBudget(
  result: ServiceCheckResult,
  budget: number | undefined
): { health: ServiceStatusRow["health"]; detail: string } {
  if (budget === undefined || result.costUsd === undefined) {
    return { health: result.health, detail: result.detail };
  }
  if (result.costUsd >= budget) {
    return {
      health: "error",
      detail: `${result.detail} That's at or over the $${budget.toFixed(2)} monthly budget you set.`,
    };
  }
  if (result.costUsd >= budget * 0.8) {
    return {
      health: result.health === "error" ? "error" : "warning",
      detail: `${result.detail} Approaching the $${budget.toFixed(2)} monthly budget you set.`,
    };
  }
  return { health: result.health, detail: result.detail };
}

async function buildRows(): Promise<ServiceStatusRow[]> {
  const tracking = await getServiceTracking();

  const checkable = SERVICE_REGISTRY.filter((def) => def.id in LIVE_CHECKS);
  const results = await Promise.all(checkable.map((def) => runLiveCheck(def.id)));
  const resultsById = new Map(checkable.map((def, i) => [def.id, results[i]]));

  return SERVICE_REGISTRY.map((def) => {
    const entry = tracking[def.id];
    if (def.checkKind === "manual") {
      const { health, detail } = manualRow(def.id, tracking);
      return {
        id: def.id,
        label: def.label,
        description: def.description,
        checkKind: def.checkKind,
        dashboardUrl: def.dashboardUrl,
        health,
        detail,
        lastReviewedAt: entry?.lastReviewedAt,
        reviewStaleDays: daysSince(entry?.lastReviewedAt),
      };
    }

    const result = resultsById.get(def.id) ?? { health: "unknown" as const, detail: "No automated check for this service." };
    const { health, detail } = applyBudget(result, entry?.monthlyBudgetUsd);
    return {
      id: def.id,
      label: def.label,
      description: def.description,
      checkKind: def.checkKind,
      dashboardUrl: def.dashboardUrl,
      health,
      detail,
      metric: result.metric,
      lastReviewedAt: entry?.lastReviewedAt,
      reviewStaleDays: daysSince(entry?.lastReviewedAt),
      monthlyBudgetUsd: entry?.monthlyBudgetUsd,
    };
  });
}

export async function GET(request: NextRequest) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const refresh = request.nextUrl.searchParams.get("refresh") === "1";

  if (!refresh && cache && cache.expiresAt > Date.now()) {
    return NextResponse.json(
      { data: { rows: cache.rows, staleReviewDays: STALE_REVIEW_DAYS } },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const rows = await buildRows();
  cache = { rows, expiresAt: Date.now() + CACHE_TTL_MS };

  return NextResponse.json(
    { data: { rows, staleReviewDays: STALE_REVIEW_DAYS } },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireRole("PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const { id, action } = body as { id?: string; action?: string };

  if (typeof id !== "string" || !SERVICE_REGISTRY.some((def) => def.id === id)) {
    return NextResponse.json({ error: "Unknown service id" }, { status: 400 });
  }

  if (action === "review") {
    await markServiceReviewed(id);
  } else if (action === "budget") {
    const raw = (body as { monthlyBudgetUsd?: unknown }).monthlyBudgetUsd;
    if (raw === null) {
      await setServiceBudget(id, null);
    } else {
      const budget = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(budget) || budget < 0) {
        return NextResponse.json({ error: "monthlyBudgetUsd must be a non-negative number" }, { status: 400 });
      }
      await setServiceBudget(id, budget);
    }
  } else {
    return NextResponse.json({ error: "action must be \"review\" or \"budget\"" }, { status: 400 });
  }

  cache = null;
  const rows = await buildRows();
  cache = { rows, expiresAt: Date.now() + CACHE_TTL_MS };

  return NextResponse.json(
    { data: { rows, staleReviewDays: STALE_REVIEW_DAYS } },
    { headers: { "Cache-Control": "no-store" } }
  );
}
