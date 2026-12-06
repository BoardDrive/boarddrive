import { NextResponse } from "next/server";
import { handleStripeWebhook } from "@/ee";
import { billingAvailable } from "@/lib/billing/guard";

/**
 * POST /api/webhooks/stripe — Stripe's callback, and the only unauthenticated
 * route in the billing surface.
 *
 * It has no session and no tenant context by design: Stripe is the caller.
 * What makes it safe is the signature check inside `handleStripeWebhook`,
 * which is why the raw body is read as text and never parsed here — JSON
 * round-tripping changes the bytes the signature was computed over.
 */

export async function POST(request: Request) {
  if (!billingAvailable()) {
    return NextResponse.json({ error: "Billing is not available in this build." }, { status: 501 });
  }

  const rawBody = await request.text();
  const signature = request.headers.get("stripe-signature");
  const result = await handleStripeWebhook(rawBody, signature);
  return NextResponse.json(result.body, { status: result.status });
}
