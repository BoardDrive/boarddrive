/**
 * The signup → first-session handoff.
 *
 * Signup verifies who someone is with Google (identity.ts), then creates their
 * district. Sending them back through Google to sign in to it asked the same
 * question twice — an account chooser for the account they picked a minute
 * earlier. Instead, the route that finishes signup mints a one-time handoff,
 * and the `signup-handoff` Credentials provider in src/lib/auth.ts trades it
 * for the session.
 *
 * What makes that no weaker than the Google sign-in it replaces:
 *
 * - It is minted only by POST /api/signup/finish, which requires the same
 *   signed Google identity cookie provisioning did, and only for the SUPERUSER
 *   row provisioning created for that exact address.
 * - It produces a session for that one row in that one district, and nothing
 *   else — the provider resolves the tenant from the handoff itself, so the
 *   fail-closed "no tenant, no sign-in" rule still holds.
 * - It is single-use (consumed by a DELETE … RETURNING) and lasts minutes.
 * - The secret lives in an httpOnly cookie, never in the page or a URL, so it
 *   only works from the browser that completed signup.
 *
 * Stored in the tenant's own `verification_tokens` table, hashed, under an
 * identifier prefix no Auth.js email token can have (those are bare
 * addresses), so the two never collide.
 */
import { createHash, randomBytes } from "crypto";
import { and, eq, gt, like } from "drizzle-orm";
import type { TenantDatabase } from "@/lib/db/tenant-db";
import { verificationTokens } from "@/lib/db/schema";
import { SLUG_RE } from "@/lib/auth-tenant";

export const SIGNUP_HANDOFF_COOKIE = "bd-signup-handoff";
/** Long enough for the finish request to come back and the client to call
 * signIn(); short enough that a forgotten tab is worth nothing. */
export const SIGNUP_HANDOFF_MAX_AGE = 5 * 60;

const IDENTIFIER_PREFIX = "signup-handoff:";

function hash(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/**
 * Mint a handoff for `email` in this district. Returns the cookie value.
 * Replaces any earlier handoff for the same address, so a retried finish
 * leaves one live token rather than several.
 */
export async function mintSignupHandoff(
  db: TenantDatabase,
  slug: string,
  email: string
): Promise<string> {
  const secret = randomBytes(32).toString("base64url");
  const identifier = `${IDENTIFIER_PREFIX}${email.toLowerCase()}`;
  await db.delete(verificationTokens).where(eq(verificationTokens.identifier, identifier));
  await db.insert(verificationTokens).values({
    identifier,
    token: hash(secret),
    expires: new Date(Date.now() + SIGNUP_HANDOFF_MAX_AGE * 1000),
  });
  return `${slug}.${secret}`;
}

/** Split a cookie value into its district slug and secret, or null. */
export function parseSignupHandoff(
  raw: string | null | undefined
): { slug: string; secret: string } | null {
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot < 1) return null;
  const slug = raw.slice(0, dot).toLowerCase();
  const secret = raw.slice(dot + 1);
  if (!SLUG_RE.test(slug) || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return null;
  return { slug, secret };
}

/**
 * Consume a handoff: delete it and return the address it was minted for, or
 * null when it is unknown, already used, or expired. One statement, so two
 * concurrent attempts cannot both succeed.
 */
export async function consumeSignupHandoff(
  db: TenantDatabase,
  secret: string
): Promise<string | null> {
  const [row] = await db
    .delete(verificationTokens)
    .where(
      and(
        eq(verificationTokens.token, hash(secret)),
        like(verificationTokens.identifier, `${IDENTIFIER_PREFIX}%`),
        gt(verificationTokens.expires, new Date())
      )
    )
    .returning({ identifier: verificationTokens.identifier });
  return row ? row.identifier.slice(IDENTIFIER_PREFIX.length) : null;
}

/** Read the handoff cookie off a raw request (Auth.js hands authorize() one). */
export function handoffFromRequest(req: Request | undefined): string | null {
  const header = req?.headers.get("cookie") ?? "";
  const match = header.match(new RegExp(`(?:^|;\\s*)${SIGNUP_HANDOFF_COOKIE}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}
