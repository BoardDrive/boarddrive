import { NextResponse } from "next/server";
import { cancelPendingChange } from "@/ee";
import { requireBilling } from "@/lib/billing/guard";

/** POST /api/billing/cancel-change — call off a scheduled downgrade or cancellation. */
export async function POST() {
  const gate = await requireBilling();
  if ("response" in gate) return gate.response;

  try {
    await cancelPendingChange(gate.tenantId);
    return NextResponse.json({ status: "success" });
  } catch (err) {
    console.error("[/api/billing/cancel-change] failed:", err);
    return NextResponse.json({ error: "Could not cancel the pending change." }, { status: 500 });
  }
}
