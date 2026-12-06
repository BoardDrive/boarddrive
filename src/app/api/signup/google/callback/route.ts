/**
 * GET /api/signup/google/callback — finish the signup-only Google round trip.
 *
 * Establishes identity and nothing else: no session is created here, and no
 * `users` row is written. The verified email goes into a signed, short-lived
 * cookie that the provisioning route reads server-side.
 *
 * Every outcome — including "your district already has an account" — lands
 * back on /signup, which reads the situation from /api/signup/session rather
 * than from the URL. Nothing about who owns a domain travels in a query
 * string.
 */
import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { isMultiTenant } from "@/lib/deployment";
import {
  SIGNUP_COOKIE,
  SIGNUP_COOKIE_MAX_AGE,
  SIGNUP_STATE_COOKIE,
  encodeSignupIdentity,
  signupCookieOptions,
} from "@/lib/signup/identity";
import { exchangeCodeForProfile, googleSignupClient, SIGNUP_REDIRECT_PATH } from "@/lib/signup/google-oauth";
import { emailDomain } from "@/lib/signup/domain";

function fail(request: NextRequest, reason: string): NextResponse {
  const res = NextResponse.redirect(new URL(`/signup?error=${reason}`, request.url));
  res.cookies.set(SIGNUP_STATE_COOKIE, "", signupCookieOptions(0));
  return res;
}

function statesMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export async function GET(request: NextRequest) {
  if (!isMultiTenant()) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const expectedState = request.cookies.get(SIGNUP_STATE_COOKIE)?.value;
  const state = request.nextUrl.searchParams.get("state");
  const code = request.nextUrl.searchParams.get("code");

  // The user pressed Cancel on Google's consent screen.
  if (request.nextUrl.searchParams.get("error")) return fail(request, "google-cancelled");
  if (!expectedState || !state || !statesMatch(expectedState, state)) {
    return fail(request, "google-state");
  }
  if (!code) return fail(request, "google-failed");

  const client = await googleSignupClient();
  if (!client) return fail(request, "google-unconfigured");

  const redirectUri = new URL(SIGNUP_REDIRECT_PATH, request.nextUrl.origin).toString();
  const profile = await exchangeCodeForProfile({ code, redirectUri, client });
  if (!profile) return fail(request, "google-failed");

  const domain = emailDomain(profile.email);
  if (!domain) return fail(request, "google-failed");

  const identity = {
    email: profile.email,
    name: profile.name,
    domain,
    hd: profile.hd,
    exp: Math.floor(Date.now() / 1000) + SIGNUP_COOKIE_MAX_AGE,
  };

  // Whether this domain is usable is decided by /api/signup/session, not here.
  // A personal address or an already-claimed domain still gets an identity
  // cookie, because the wizard's next screen is about THAT person's situation
  // — "Highland Park 115 already has an account, ask its owner for an invite",
  // or a contact form for a district our email checks did not recognise — and
  // neither is sayable until we know who is asking.
  const res = NextResponse.redirect(new URL("/signup", request.url));
  res.cookies.set(SIGNUP_COOKIE, encodeSignupIdentity(identity), signupCookieOptions(SIGNUP_COOKIE_MAX_AGE));
  res.cookies.set(SIGNUP_STATE_COOKIE, "", signupCookieOptions(0));
  return res;
}
