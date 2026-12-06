import { NextResponse } from "next/server";
import { createPortalSession } from "@/ee";
import { billingPageUrl, requireBilling } from "@/lib/billing/guard";

/**
 * POST /api/billing/portal — a Stripe-hosted session for the card on file,
 * billing address and invoice history.
 *
 * Deliberately not rebuilt in-app: card details and PDF invoices are exactly
 * the things worth never touching ourselves.
 */
export async function POST() {
  const gate = await requireBilling();
  if ("response" in gate) return gate.response;

  try {
    const url = await createPortalSession(gate.tenantId, await billingPageUrl());
    return NextResponse.json({ url });
  } catch (err) {
    console.error("[/api/billing/portal] failed:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not open the billing portal." },
      { status: 500 }
    );
  }
}
