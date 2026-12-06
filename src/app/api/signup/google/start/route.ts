/**
 * GET /api/signup/google/start — begin the signup-only Google round trip.
 *
 * Sets a single-use `state` cookie and redirects to Google. The callback
 * refuses any response whose state does not match, which is what stops a
 * third party from feeding this browser someone else's authorization code.
 */
import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { isMultiTenant } from "@/lib/deployment";
import {
  SIGNUP_COOKIE_MAX_AGE,
  SIGNUP_STATE_COOKIE,
  signupCookieOptions,
} from "@/lib/signup/identity";
import {
  authorizeUrl,
  googleSignupClient,
  SIGNUP_REDIRECT_PATH,
} from "@/lib/signup/google-oauth";

export async function GET(request: NextRequest) {
  // Self-serve signup only means anything where districts are plural.
  if (!isMultiTenant()) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const client = await googleSignupClient();
  if (!client) {
    return NextResponse.redirect(new URL("/signup?error=google-unconfigured", request.url));
  }

  const state = randomBytes(32).toString("base64url");
  const redirectUri = new URL(SIGNUP_REDIRECT_PATH, request.nextUrl.origin).toString();

  const res = NextResponse.redirect(
    authorizeUrl({ clientId: client.clientId, redirectUri, state })
  );
  res.cookies.set(SIGNUP_STATE_COOKIE, state, signupCookieOptions(SIGNUP_COOKIE_MAX_AGE));
  return res;
}
