import { NextResponse } from "next/server";
import { createPricingGroup, listPricingGroups } from "@/lib/billing/pricing-groups";
import { requirePlatformBilling } from "@/lib/billing/guard";
import { isPricingGroupSlug, validateGroupPricing } from "@/lib/billing/plans";

/**
 * Pricing groups — the co-op and county rates a set of districts buys at.
 *
 * Platform-admin only, and deliberately with no district-facing counterpart: a
 * district may choose its tier but never the number it is charged for one, so
 * there is no `PUT /api/settings` key for this and no entry in
 * `TENANT_WRITABLE_SETTING_KEYS`.
 */

/** GET — every group, with how many districts buy through it. */
export async function GET() {
  const gate = await requirePlatformBilling();
  if ("response" in gate) return gate.response;

  return NextResponse.json(
    { groups: await listPricingGroups() },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * POST — create a group.
 *
 * Nothing reaches Stripe here. Prices there are immutable, so a new rate is
 * only real once `POST /api/platform/billing/sync` mints the price for it —
 * the same staleness the platform list price has, and surfaced the same way.
 */
export async function POST(request: Request) {
  const gate = await requirePlatformBilling();
  if ("response" in gate) return gate.response;

  const body = await request.json().catch(() => ({}));
  const { slug, name, annualCents } = body as {
    slug?: unknown;
    name?: unknown;
    annualCents?: unknown;
  };

  if (typeof name !== "string" || name.trim().length === 0) {
    return NextResponse.json({ error: "A name is required." }, { status: 400 });
  }
  // The slug becomes a segment of the Stripe price-map key, so a colon in it
  // would make the webhook resolve the wrong tier for every member district.
  if (!isPricingGroupSlug(slug)) {
    return NextResponse.json(
      {
        error:
          "The slug must be lowercase letters, numbers and hyphens, starting with a letter or number.",
      },
      { status: 400 }
    );
  }

  const invalid = validateGroupPricing(annualCents);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

  try {
    const group = await createPricingGroup({
      slug,
      name: name.trim(),
      annualCents: (annualCents as Record<string, number> | undefined) ?? {},
    });
    return NextResponse.json({ group }, { status: 201 });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return NextResponse.json(
        { error: "A pricing group already uses that slug." },
        { status: 409 }
      );
    }
    console.error("[/api/platform/billing/groups] create failed:", err);
    return NextResponse.json({ error: "Could not create the pricing group." }, { status: 500 });
  }
}

/** Postgres 23505. The slug is unique, and a retyped one is a 409, not a 500. */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "23505";
}
