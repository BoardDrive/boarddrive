/**
 * The signup-only Google round trip.
 *
 * Separate from NextAuth on purpose. NextAuth's Google provider signs a user
 * INTO a district, and its signIn callback fails closed when it cannot name
 * one — which is correct, and which is exactly why signup cannot use it: at
 * this point in the flow the district does not exist yet. This flow proves an
 * email address and stops there. No session, no adapter, no `users` row.
 *
 * The authorization-code flow, not an ID token posted from the browser: the
 * id_token here arrives in the body of OUR server's direct TLS call to Google's
 * token endpoint, so it needs no signature verification — nothing untrusted
 * ever handled it. (The claims are still checked below; `aud` in particular,
 * because an id_token minted for a different client is a different
 * application's user.)
 *
 * Scope is `openid email profile` and nothing else, so Google's consent screen
 * says only that BoardDrive will see their name and email address.
 */
import { getPlatformSetting } from "@/lib/settings";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

/** Path Google redirects back to. Must be registered on the OAuth client. */
export const SIGNUP_REDIRECT_PATH = "/api/signup/google/callback";

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

export async function googleSignupClient(): Promise<GoogleClient | null> {
  const [clientId, clientSecret] = await Promise.all([
    getPlatformSetting("googleClientId"),
    getPlatformSetting("googleClientSecret"),
  ]);
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function authorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", params.state);
  // Ask every time rather than silently reusing whichever account the browser
  // last used — a secretary signing their district up must be able to pick
  // their work address over a personal one already signed in.
  url.searchParams.set("prompt", "select_account");
  return url.toString();
}

export interface GoogleProfile {
  email: string;
  name: string | null;
  /**
   * Google's hosted-domain claim: the Workspace domain that administers this
   * account, or null for a consumer account.
   *
   * Google sets it, we read it out of an id_token that arrived over our own
   * TLS call to Google — so unlike anything the browser could tell us, it is
   * an assertion by the domain's own identity provider. src/lib/signup/
   * org-email.ts is what acts on it.
   */
  hd: string | null;
}

/**
 * Exchange an authorization code for the signed-in user's verified email.
 *
 * Returns null on any failure — a bad code, a token endpoint error, an
 * unverified address, or an id_token minted for another client. The caller
 * turns that into one generic "sign-in failed" for the same reason auth does:
 * a stranger learns nothing about which part went wrong.
 */
export async function exchangeCodeForProfile(params: {
  code: string;
  redirectUri: string;
  client: GoogleClient;
}): Promise<GoogleProfile | null> {
  const body = new URLSearchParams({
    code: params.code,
    client_id: params.client.clientId,
    client_secret: params.client.clientSecret,
    redirect_uri: params.redirectUri,
    grant_type: "authorization_code",
  });

  let res: Response;
  try {
    res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
  } catch (err) {
    console.error("[/api/signup/google/callback] token exchange failed:", err);
    return null;
  }
  if (!res.ok) {
    // Google's error body names the client and redirect URI; log the status
    // only, so a misconfiguration is visible without the response landing in
    // logs alongside the code that was just exchanged.
    console.error("[/api/signup/google/callback] token endpoint returned", res.status);
    return null;
  }

  const json = (await res.json().catch(() => null)) as { id_token?: string } | null;
  const idToken = json?.id_token;
  if (!idToken) return null;

  const claims = decodeIdTokenClaims(idToken);
  if (!claims) return null;

  // An id_token issued to a different client would authenticate a user of a
  // different application entirely.
  if (claims.aud !== params.client.clientId) return null;
  if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") {
    return null;
  }
  if (typeof claims.exp === "number" && claims.exp * 1000 <= Date.now()) return null;
  // A Google account can carry an address it has not proved it controls.
  // Seeding one as a district's SUPERUSER would hand that district to whoever
  // typed the address.
  if (claims.email_verified !== true) return null;
  if (typeof claims.email !== "string" || !claims.email.includes("@")) return null;

  return {
    email: claims.email.toLowerCase(),
    name: typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : null,
    hd: typeof claims.hd === "string" && claims.hd.trim() ? claims.hd.trim().toLowerCase() : null,
  };
}

interface IdTokenClaims {
  aud?: unknown;
  iss?: unknown;
  exp?: unknown;
  email?: unknown;
  email_verified?: unknown;
  name?: unknown;
  hd?: unknown;
}

/**
 * Read an id_token's payload without verifying its signature.
 *
 * Safe ONLY because of where the token came from: the body of a direct
 * server-to-server TLS response from Google's token endpoint. Never call this
 * on a token that arrived from a browser.
 */
function decodeIdTokenClaims(idToken: string): IdTokenClaims | null {
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as IdTokenClaims;
  } catch {
    return null;
  }
}
