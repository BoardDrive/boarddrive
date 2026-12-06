import { NextResponse } from "next/server";
import { requirePlatformBilling } from "@/lib/billing/guard";
import {
  addPricingGroupDomains,
  getPricingGroup,
  removePricingGroupDomain,
} from "@/lib/billing/pricing-groups";

/**
 * The email domains that enrol a district into this pricing group when it signs
 * up — what makes a county rate self-serve instead of a list somebody has to
 * remember to apply.
 *
 * Adding a domain affects signups from now on. It does not move districts that
 * already exist: repricing one is a deliberate act on the Billing page, since a
 * district already subscribed keeps the price its subscription references
 * either way.
 */

/**
 * Enough for any county's roster many times over, and small enough that a
 * pasted mailbox export is refused rather than parsed for a second.
 */
const MAX_PASTE_LENGTH = 100_000;

/**
 * POST — claim domains for this group from a pasted block of addresses.
 *
 * Accepts addresses, URLs or bare domains, in any mix and any separator; one
 * line is just a list of one. It answers 200 with a per-entry report rather
 * than an error, because a paste is normally PART right: twenty new domains,
 * three already here and one held by the next county over is a successful
 * request with something to tell the administrator, not a failure. The UI
 * turns the report into a sentence.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  const gate = await requirePlatformBilling();
  if ("response" in gate) return gate.response;

  const { groupId } = await params;
  if (!(await getPricingGroup(groupId))) {
    return NextResponse.json({ error: "No such pricing group." }, { status: 404 });
  }

  const body = await request.json().catch(() => ({}));
  const { domains } = body as { domains?: unknown };
  if (typeof domains !== "string" || domains.trim().length === 0) {
    return NextResponse.json({ error: "Enter an email address or domain." }, { status: 400 });
  }
  if (domains.length > MAX_PASTE_LENGTH) {
    return NextResponse.json(
      { error: "That is too much text to read at once. Paste it in smaller batches." },
      { status: 400 }
    );
  }

  const report = await addPricingGroupDomains(groupId, domains);
  // Nothing usable in the whole paste: that IS a failed request, and answering
  // 200 would leave the UI reporting a success with no effect.
  if (
    report.added.length === 0 &&
    report.alreadyHere.length === 0 &&
    report.taken.length === 0 &&
    report.personal.length === 0
  ) {
    return NextResponse.json(
      { error: "No email domains found in that.", report },
      { status: 400 }
    );
  }
  return NextResponse.json({ report });
}

/**
 * DELETE — release a domain.
 *
 * The domain travels in the body rather than the path: it contains dots and is
 * user-supplied, and a path segment would need encoding at every call site for
 * no benefit.
 */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ groupId: string }> }
) {
  const gate = await requirePlatformBilling();
  if ("response" in gate) return gate.response;

  const { groupId } = await params;
  const body = await request.json().catch(() => ({}));
  const { domain } = body as { domain?: unknown };
  if (typeof domain !== "string" || domain.trim().length === 0) {
    return NextResponse.json({ error: "Which domain?" }, { status: 400 });
  }

  const removed = await removePricingGroupDomain(groupId, domain);
  if (!removed) {
    return NextResponse.json(
      { error: "This group does not claim that domain." },
      { status: 404 }
    );
  }
  return NextResponse.json({ status: "success" });
}
