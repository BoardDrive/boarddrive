/**
 * GET /api/signup/session — what the wizard is allowed to do next.
 *
 * The wizard asks the server rather than reading a query string, because the
 * two interesting answers are both server-side facts: the Google-verified
 * email (in a signed cookie the client cannot edit) and whether this district
 * already has an account (a control-DB lookup).
 *
 * Naming the existing district in the response is deliberate. The caller has
 * just proved, via Google, that they hold an address at that domain — telling
 * a verified member of the district that their district already has an account
 * is the whole point of the check, and "an account exists, good luck" would
 * leave a real secretary at a dead end.
 */
import { NextRequest, NextResponse } from "next/server";
import { isMultiTenant } from "@/lib/deployment";
import { SIGNUP_COOKIE, decodeSignupIdentity } from "@/lib/signup/identity";
import { findDomainClaim } from "@/lib/signup/domain";
import { classifyOrgEmail, refusalMessage } from "@/lib/signup/org-email";

export async function GET(request: NextRequest) {
  if (!isMultiTenant()) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const identity = decodeSignupIdentity(request.cookies.get(SIGNUP_COOKIE)?.value);
  if (!identity) {
    return NextResponse.json({ status: "anonymous" });
  }

  // Before the domain claim, not after: an address we will not accept has no
  // business being told who owns its domain, and "already taken" would be a
  // confusing thing to say to someone whose address was never eligible.
  const org = await classifyOrgEmail(identity.domain, identity.hd);
  if (!org.allowed) {
    return NextResponse.json({
      status: "not-org-email",
      email: identity.email,
      domain: identity.domain,
      reason: org.reason,
      message: refusalMessage(org.reason),
      // Only this one is worth a retry — the rest will not change on a refresh.
      retryable: org.reason === "dns-unavailable",
    });
  }

  const claim = await findDomainClaim(identity.domain);
  if (claim?.tenantId) {
    return NextResponse.json({
      status: "domain-taken",
      email: identity.email,
      domain: identity.domain,
      district: { name: claim.tenantName, slug: claim.tenantSlug },
    });
  }
  // A live reservation belonging to somebody else's in-flight signup. Rare,
  // and it clears itself — say so rather than showing a wizard that will 409
  // at the end.
  if (claim) {
    return NextResponse.json({
      status: "domain-pending",
      email: identity.email,
      domain: identity.domain,
    });
  }

  return NextResponse.json({
    status: "ready",
    email: identity.email,
    name: identity.name,
    domain: identity.domain,
  });
}
