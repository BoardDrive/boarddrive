/**
 * POST /api/signup — provision a district for the person who just signed in
 * with Google.
 *
 * The one public endpoint in this codebase that creates a Neon project, so
 * every brake the feature has is applied here, in this order: rate limit,
 * verified identity, personal-address refusal, domain claim, fleet ceiling.
 * The checks that matter are the two durable ones — the domain claim's primary
 * key and the FREE ceiling — because they survive a restart and the in-memory
 * limiter does not.
 *
 * The SUPERUSER's email comes from the signed identity cookie and NEVER from
 * the request body. A district is handed to whoever completed OAuth; a
 * client-supplied email would let a stranger seed themselves into a district
 * they will then own.
 *
 * Only the district is created here — name and web address are all it needs.
 * The wizard calls this as soon as the web address is chosen and lets it run
 * while the person fills in their first meeting, which is what hides the
 * tens of seconds provisioning takes. The meeting, and the session, come from
 * POST /api/signup/finish, which requires the same identity cookie — so this
 * route re-issues it with a fresh expiry rather than clearing it.
 *
 * No session is created here. The response also sets `bd-login-tenant` to the
 * new slug, so if the finish step's handoff ever fails, the ordinary Google
 * sign-in path still lands them in their district.
 */
import { NextRequest, NextResponse } from "next/server";
import { isMultiTenant } from "@/lib/deployment";
import { getControlDb } from "@/lib/db/control";
import { createTenant } from "@/lib/db/create-tenant";
import { LOGIN_TENANT_COOKIE, LOGIN_TENANT_COOKIE_MAX_AGE } from "@/lib/auth-tenant";
import { getPlatformSetting } from "@/lib/settings";
import {
  SIGNUP_COOKIE,
  SIGNUP_COOKIE_MAX_AGE,
  decodeSignupIdentity,
  encodeSignupIdentity,
  signupCookieOptions,
} from "@/lib/signup/identity";
import {
  claimDomain,
  countFreeTenants,
  findDomainClaim,
  releaseDomainReservation,
  reserveDomain,
} from "@/lib/signup/domain";
import { classifyOrgEmail, refusalMessage } from "@/lib/signup/org-email";
import {
  pricingGroupForEmailDomain,
  setTenantPricingGroup,
} from "@/lib/billing/pricing-groups";
import { notifyOperatorOfSignup } from "@/lib/signup/notify-operator";
import { sanitizeSlug, slugShapeError } from "@/lib/signup/slug";
import {
  SIGNUP_PROVISION_LIMIT,
  clientIp,
  signupRateLimited,
} from "@/lib/signup/rate-limit";

/** Districts on the FREE plan before signup starts refusing new ones. */
const DEFAULT_FREE_TENANT_LIMIT = 250;

async function freeTenantCeiling(): Promise<number> {
  const raw = await getPlatformSetting("freeTenantLimit");
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_FREE_TENANT_LIMIT;
}

export async function POST(request: NextRequest) {
  if (!isMultiTenant()) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const ip = clientIp(request.headers);
  if (signupRateLimited(`${ip}:provision`, SIGNUP_PROVISION_LIMIT)) {
    return NextResponse.json(
      { error: "Too many signups from this connection. Try again later." },
      { status: 429 }
    );
  }

  const identity = decodeSignupIdentity(request.cookies.get(SIGNUP_COOKIE)?.value);
  if (!identity) {
    return NextResponse.json(
      { error: "Your sign-in expired. Start again with Google." },
      { status: 401 }
    );
  }
  // Re-run the org-email gate here rather than trusting that the wizard only
  // shows the form to addresses that passed it. /api/signup/session is an
  // affordance; this is the gate. A hand-rolled POST with a valid identity
  // cookie hits exactly this check.
  const org = await classifyOrgEmail(identity.domain, identity.hd);
  if (!org.allowed) {
    return NextResponse.json(
      { error: refusalMessage(org.reason) },
      // A DNS failure is ours, not the caller's, and is worth retrying.
      { status: org.reason === "dns-unavailable" ? 503 : 403 }
    );
  }
  if (signupRateLimited(`${identity.domain}:provision`, SIGNUP_PROVISION_LIMIT)) {
    return NextResponse.json(
      { error: "Too many signups for this organization. Try again later." },
      { status: 429 }
    );
  }

  const body = await request.json().catch(() => null);
  const districtName = typeof body?.districtName === "string" ? body.districtName.trim() : "";
  const rawSlug = typeof body?.slug === "string" ? body.slug.trim() : "";

  if (!districtName || districtName.length > 255) {
    return NextResponse.json({ error: "Enter your organization's name." }, { status: 400 });
  }
  const slug = sanitizeSlug(rawSlug);
  if (!slug) {
    return NextResponse.json({ error: "Choose a web address for your organization." }, { status: 400 });
  }
  const shape = slugShapeError(slug);
  if (shape) return NextResponse.json({ error: shape }, { status: 400 });

  const control = getControlDb();

  // Checked before the reservation so a slug collision does not consume the
  // domain, and re-checked implicitly by provisioning's own CREATE.
  const slugTaken = await control.query.tenants.findFirst({
    where: (t, { eq: equals }) => equals(t.slug, slug),
  });
  if (slugTaken) {
    return NextResponse.json(
      { error: `"${slug}" is already taken. Choose another web address.` },
      { status: 409 }
    );
  }

  const existingClaim = await findDomainClaim(identity.domain);
  if (existingClaim?.tenantId) {
    return NextResponse.json(
      {
        error: `${existingClaim.tenantName ?? "Your organization"} already has a BoardDrive account. Ask them to invite you.`,
      },
      { status: 409 }
    );
  }

  if ((await countFreeTenants()) >= (await freeTenantCeiling())) {
    return NextResponse.json(
      {
        error:
          "Free trials are full right now. Leave us a note at hello@boarddrive.com and we'll open one up.",
      },
      { status: 503 }
    );
  }

  // The lock. Held across provisioning, which takes tens of seconds — long
  // enough for an impatient second click to start a second Neon project.
  if (!(await reserveDomain(identity.domain, identity.email))) {
    return NextResponse.json(
      { error: "A signup for this organization is already in progress." },
      { status: 409 }
    );
  }

  const created = await createTenant({
    name: districtName,
    slug,
    plan: "FREE",
    status: "ACTIVE",
    adminEmail: identity.email,
    adminName: identity.name,
    // Their own first meeting is created by /api/signup/finish; an example would put a FREE
    // district at its one-meeting cap before it ever signed in.
    seedExamples: false,
    // FREE districts cannot connect a Drive, so a dedicated GCP service
    // account would be a permanently unused entry against a 100-per-project
    // quota shared with districts that pay.
    provisionServiceAccount: false,
    // Published agendas start hidden from the public: a district opts IN to
    // publishing rather than out. The wizard no longer asks — it was the one
    // question on the meeting screen that needed thought — and the dashboard's
    // settings-review banner puts it in front of the district's superusers,
    // with the publish dialog saying so at the moment it matters. Seeded
    // explicitly so the stored value matches what the server does.
    // AI attachment descriptions start ON for a self-serve district — the
    // registry default stays off so existing districts are not switched on by
    // a deploy (see the note on aiAttachmentSummaryEnabled in
    // src/lib/features.ts). The consent mode is left unset, which reads as
    // "ask": each uploader still decides per file.
    extraSettings: {
      publicArchiveMode: "hidden",
      hideFromPublic: "true",
      aiAttachmentSummaryEnabled: "true",
    },
  });

  if (!created.ok) {
    await releaseDomainReservation(identity.domain);
    console.error("[/api/signup] district creation failed:", created.error);
    return NextResponse.json({ error: created.error }, { status: 500 });
  }

  await claimDomain(identity.domain, created.tenant.id);

  /*
   * Enrol into a county or co-op rate, if this district's email domain is on
   * one's list. `identity.domain` is the VERIFIED domain from the signed
   * identity cookie — the same value every check above ran on — never anything
   * from the request body, or a stranger could type their way onto a negotiated
   * rate.
   *
   * Non-fatal, like the two seeding steps below. Nothing is granted here that
   * money has not paid for: the district is provisioned on FREE either way, and
   * this only changes which price it is QUOTED when it comes to buy. A district
   * left on list pricing is a row a platform admin fixes in one click; failing
   * a completed signup — after the Neon project exists and the domain is
   * claimed — over a pricing lookup would be far worse.
   */
  let pricingGroupName: string | null = null;
  try {
    const group = await pricingGroupForEmailDomain(identity.domain);
    if (group) {
      await setTenantPricingGroup(created.tenant.id, group.id);
      pricingGroupName = group.name;
    }
  } catch (err) {
    console.error("[/api/signup] failed to apply a pricing group:", err);
  }

  // Never throws — see notify-operator.ts.
  await notifyOperatorOfSignup({
    districtName,
    slug: created.tenant.slug,
    email: identity.email,
    name: identity.name ?? null,
    domain: identity.domain,
    pricingGroup: pricingGroupName,
    origin: request.nextUrl.origin,
  });

  const res = NextResponse.json({ slug: created.tenant.slug });
  // Carries the new district through the Google round trip the client starts
  // next — the same cookie the proxy sets on /{slug}/login.
  res.cookies.set(LOGIN_TENANT_COOKIE, created.tenant.slug, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: LOGIN_TENANT_COOKIE_MAX_AGE,
  });
  // Fresh expiry: the finish step needs this identity after the person has
  // spent a while on the earlier screens, and provisioning itself takes up to
  // a minute. Same verified identity, re-signed — nothing new is asserted.
  res.cookies.set(
    SIGNUP_COOKIE,
    encodeSignupIdentity({
      ...identity,
      exp: Math.floor(Date.now() / 1000) + SIGNUP_COOKIE_MAX_AGE,
    }),
    signupCookieOptions(SIGNUP_COOKIE_MAX_AGE)
  );
  return res;
}
