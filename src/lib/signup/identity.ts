/**
 * Who is signing up, established BEFORE any district exists.
 *
 * Sign-in fails closed when no tenant resolves (src/lib/auth-tenant.ts) — that
 * invariant is what stops a Google account from landing in an arbitrary
 * district, and it must not be relaxed just because signup happens to run
 * before there is a district to land in. So signup does not create a session
 * at all. It establishes identity only: a Google-verified email parked in a
 * short-lived signed cookie, which the provisioning route reads server-side to
 * decide whose email becomes the district's first SUPERUSER.
 *
 * The cookie is signed rather than encrypted — its contents are the user's own
 * email and name, which they just typed into Google, so there is nothing to
 * hide from them. What matters is that they cannot CHANGE it: the email seeded
 * as SUPERUSER must be the one that completed OAuth, never a field posted by
 * the client. HMAC-SHA256 over the payload with AUTH_SECRET is what enforces
 * that, and the expiry bounds how long a stolen cookie is worth anything.
 *
 * Once the district exists the flow hands off to the ordinary sign-in path
 * (bd-login-tenant + Google), and this cookie is cleared.
 */
import { createHmac, timingSafeEqual } from "crypto";

export const SIGNUP_COOKIE = "bd-signup";
export const SIGNUP_STATE_COOKIE = "bd-signup-state";
/** Same 15 minutes as LOGIN_TENANT_COOKIE_MAX_AGE — one wizard sitting. */
export const SIGNUP_COOKIE_MAX_AGE = 15 * 60;

export interface SignupIdentity {
  /** Google-verified, lowercased. */
  email: string;
  /** Display name from Google, or null when it withheld one. */
  name: string | null;
  /** Domain part of `email`, precomputed so callers cannot disagree about it. */
  domain: string;
  /**
   * Google's hosted-domain claim, or null for a consumer account.
   *
   * Carried in the cookie so the org-email gate can be re-applied on the
   * provisioning request without a second OAuth round trip. Signed along with
   * everything else — a client that could set this could hand itself the
   * strongest signal the gate has.
   */
  hd: string | null;
  /** Unix seconds. */
  exp: number;
}

function secret(): string {
  const value = process.env.AUTH_SECRET;
  if (!value) {
    // Signing with a fallback would make the cookie forgeable, and a forgeable
    // cookie is a stranger seeding their own email as a district's SUPERUSER.
    throw new Error("AUTH_SECRET is not set — signup cannot sign its identity cookie.");
  }
  return value;
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

/** Encode an identity into the cookie value. */
export function encodeSignupIdentity(identity: SignupIdentity): string {
  const payload = Buffer.from(JSON.stringify(identity), "utf8").toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/**
 * Decode and verify a cookie value, or null when it is missing, tampered with
 * or expired. Every failure is the same null — a caller that could tell them
 * apart would leak whether a given payload was correctly signed.
 */
export function decodeSignupIdentity(raw: string | undefined | null): SignupIdentity | null {
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot < 1) return null;
  const payload = raw.slice(0, dot);
  const provided = raw.slice(dot + 1);

  let expected: string;
  try {
    expected = sign(payload);
  } catch {
    return null;
  }
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { email, name, domain, hd, exp } = parsed as Record<string, unknown>;
  if (typeof email !== "string" || typeof domain !== "string" || typeof exp !== "number") {
    return null;
  }
  if (exp * 1000 <= Date.now()) return null;

  return {
    email,
    name: typeof name === "string" ? name : null,
    domain,
    hd: typeof hd === "string" ? hd : null,
    exp,
  };
}

/** Cookie attributes shared by both signup cookies. */
export function signupCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}
