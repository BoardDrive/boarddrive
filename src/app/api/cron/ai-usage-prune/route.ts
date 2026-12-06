import { NextRequest, NextResponse } from "next/server";
import { getControlDb } from "@/lib/db/control";
import { cronAuthorized } from "@/lib/cron-auth";
import { pruneAiUsageCounters } from "@/lib/ai-quota";

// Scheduled daily by vercel.json. Deletes each district's AI usage counters
// older than AI_USAGE_KEEP_DAYS (src/lib/ai-quota.ts). These are the per-day
// counts behind the daily AI cap — not the disclosure log, which this never
// touches.
export const maxDuration = 60;

/** Districts pruned at once: each is one DELETE, on a pool capped at 3. */
const CONCURRENCY = 5;

export async function GET(request: NextRequest) {
  if (!cronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const registry = await getControlDb().query.tenants.findMany({
    columns: { id: true },
  });

  let pruned = 0;
  let failed = 0;
  for (let i = 0; i < registry.length; i += CONCURRENCY) {
    const results = await Promise.all(
      registry.slice(i, i + CONCURRENCY).map((t) => pruneAiUsageCounters(t.id)),
    );
    for (const ok of results) {
      if (ok) pruned += 1;
      else failed += 1;
    }
  }

  return NextResponse.json({ data: { pruned, failed } });
}

export const POST = GET;
