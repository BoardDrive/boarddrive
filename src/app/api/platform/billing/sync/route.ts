import { NextResponse } from "next/server";
import { syncCatalog } from "@/ee";
import { requirePlatformBilling } from "@/lib/billing/guard";

/**
 * POST /api/platform/billing/sync — create or refresh the Stripe products and
 * prices from the stored list prices.
 *
 * Idempotent: a tier whose price already matches is reused, so this is safe to
 * press twice. Existing subscribers keep the price their subscription
 * references — a sync never re-bills anyone.
 */
export async function POST() {
  const gate = await requirePlatformBilling();
  if ("response" in gate) return gate.response;

  try {
    const entries = await syncCatalog();
    return NextResponse.json({ status: "success", entries });
  } catch (err) {
    console.error("[/api/platform/billing/sync] failed:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Sync failed." },
      { status: 500 }
    );
  }
}
