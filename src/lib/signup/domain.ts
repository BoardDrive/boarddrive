/**
 * Email-domain claims — one district per email domain.
 *
 * The problem this solves is organisational, not technical: a superintendent
 * signs up for a free trial, and three weeks later the secretary — the person
 * who actually keeps the agenda — signs up again and gets a second, empty
 * district at a second URL. Both are real accounts for the same board, and
 * nothing in the product tells either of them the other exists.
 *
 * So a district's email domain is claimed by the first signup that completes,
 * and a second signup from the same domain is refused with the district's name
 * and an offer to ask its owner for an invite.
 *
 * Why this needs its own control-DB table: users live in each tenant's OWN
 * database (there is no membership table and no cross-tenant user index), so
 * "does anyone at @d901.org already have an account" is a question no query
 * can answer without opening every tenant database in the fleet. The claim
 * table is that index, and it is the only place the answer lives.
 *
 * The domain is the PRIMARY KEY, which is what makes the check race-free: two
 * simultaneous signups from the same district cannot both insert.
 */
import { and, eq, isNull, lt } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { tenantDomains, tenants } from "@/lib/db/control-schema";

/**
 * How long a reservation (a claim row with no tenant yet) holds a domain.
 *
 * Provisioning a Neon project, migrating it and seeding it takes tens of
 * seconds, and the domain must be locked for that whole window or a
 * double-submit provisions twice. It must also expire: a signup abandoned
 * mid-provision would otherwise lock its own district out forever.
 */
export const DOMAIN_RESERVATION_MS = 15 * 60_000;

/**
 * Domains that are one person's mailbox rather than one organisation's.
 *
 * These are never claimed and never block a signup — claiming gmail.com for
 * the first district that used it would lock out every other district in the
 * country. Signup refuses them outright instead: a district identified by a
 * personal address cannot be told apart from any other, which defeats the
 * point of the check above.
 *
 * Not exhaustive and does not need to be. A missed provider costs one
 * incorrect domain claim, which a platform admin can delete; the common
 * providers are what a secretary would actually reach for.
 */
const PERSONAL_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "ymail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "aol.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "protonmail.com",
  "proton.me",
  "pm.me",
  "gmx.com",
  "gmx.net",
  "mail.com",
  "zoho.com",
  "yandex.com",
  "fastmail.com",
  "comcast.net",
  "sbcglobal.net",
  "verizon.net",
  "att.net",
  "cox.net",
  "charter.net",
  "bellsouth.net",
]);

/** The domain part of an email address, lowercased, or null if unparseable. */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  // A domain with no dot is not routable mail; a domain with whitespace is
  // not a domain at all.
  if (!domain.includes(".") || /\s/.test(domain)) return null;
  return domain;
}

export function isPersonalEmailDomain(domain: string): boolean {
  return PERSONAL_EMAIL_DOMAINS.has(domain);
}

/**
 * A bare domain from whatever an administrator typed, or null if there is no
 * domain in it.
 *
 * `emailDomain()` above parses a real address arriving from OAuth, so it is
 * strict on purpose. This one reads a field a person filled in by hand, where
 * every one of these is the same intent and all of them get typed:
 *
 *   d901.org   @d901.org   secretary@d901.org   https://www.d901.org/   D901.org.
 *
 * Deliberately liberal, because the alternative is an administrator who pastes
 * an address, gets "invalid domain", and concludes the feature is broken. The
 * strictness that matters is downstream — whether the domain may be claimed at
 * all — not whether it was typed in the canonical shape.
 *
 * `www.` is stripped: it is a web host, and nobody's mail is at `@www.d901.org`.
 */
export function normalizeEmailDomain(input: string): string | null {
  let value = input.trim().toLowerCase();
  if (!value) return null;

  // A pasted URL: drop the scheme, then everything from the first path,
  // query or port separator.
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  value = value.split(/[/?#:]/)[0] ?? "";

  // A pasted address, or someone typing the "@" out of habit. lastIndexOf so a
  // quoted local part containing "@" cannot shift the split.
  const at = value.lastIndexOf("@");
  if (at !== -1) value = value.slice(at + 1);

  value = value.replace(/^www\./, "").replace(/\.+$/, "").trim();

  if (!value || value.length > 253) return null;
  // One label, then at least one more, each of letters/digits/hyphens and not
  // starting or ending with a hyphen. No trailing-dot form, no whitespace, no
  // underscores — none of which reach a school district's mail.
  if (!/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/.test(value)) {
    return null;
  }
  return value;
}

/**
 * Punctuation that survives a paste but is not part of an address: the angle
 * brackets and quotes a mail client wraps around one, and the comma or full
 * stop that ends the entry in a sentence.
 */
const EDGE_PUNCTUATION = /^[<([{"'`]+|[>)\]}"'`,;.]+$/g;

/**
 * Every email domain in a pasted block of addresses, deduplicated.
 *
 * What gets pasted is a county's roster copied out of a mail client or a
 * spreadsheet, so all of these arrive in the same box and all of them have to
 * work:
 *
 *   jane@d901.org, bob@oakridge-hs.org
 *   Jane Doe <jane@d901.org>
 *   d901.org
 *   one per line
 *
 * Bare words are **ignored rather than reported**. A paste of
 * `Jane Doe <jane@d901.org>` is one domain and two names, and an administrator
 * who is told "could not read: Jane, Doe" learns only that the box is fussy.
 * A token is worth complaining about only if it was evidently meant to be an
 * address — it has an `@` or a dot in it — and still did not parse.
 *
 * Deduplication is the main event, not a nicety: a roster of forty staff
 * addresses at one district is one domain, and the report has to say so rather
 * than claiming forty.
 */
export function parseEmailDomainList(input: string): {
  /** Normalized and deduplicated, in the order first seen. */
  domains: string[];
  /** Tokens that looked like an address and were not one. */
  invalid: string[];
} {
  const domains: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  const seenInvalid = new Set<string>();

  for (const rawToken of input.split(/[\s,;]+/)) {
    const token = rawToken.replace(EDGE_PUNCTUATION, "");
    if (!token) continue;

    const domain = normalizeEmailDomain(token);
    if (domain) {
      if (!seen.has(domain)) {
        seen.add(domain);
        domains.push(domain);
      }
      continue;
    }

    // A person's name out of a "Name <address>" pair, not a typo.
    if (!token.includes("@") && !token.includes(".")) continue;
    if (!seenInvalid.has(token)) {
      seenInvalid.add(token);
      invalid.push(token);
    }
  }

  return { domains, invalid };
}

export interface DomainClaim {
  domain: string;
  tenantId: string | null;
  tenantName: string | null;
  tenantSlug: string | null;
}

/**
 * The live claim on a domain, or null when it is free.
 *
 * Expired reservations read as free — they are rows left behind by a signup
 * that died between reserving and provisioning, and the reserving user is the
 * most likely person to try again.
 */
export async function findDomainClaim(domain: string): Promise<DomainClaim | null> {
  const control = getControlDb();
  const [row] = await control
    .select({
      domain: tenantDomains.domain,
      tenantId: tenantDomains.tenantId,
      reservedAt: tenantDomains.reservedAt,
      tenantName: tenants.name,
      tenantSlug: tenants.slug,
    })
    .from(tenantDomains)
    .leftJoin(tenants, eq(tenants.id, tenantDomains.tenantId))
    .where(eq(tenantDomains.domain, domain))
    .limit(1);
  if (!row) return null;

  if (!row.tenantId) {
    const age = Date.now() - row.reservedAt.getTime();
    if (age > DOMAIN_RESERVATION_MS) return null;
  }

  return {
    domain: row.domain,
    tenantId: row.tenantId,
    tenantName: row.tenantName ?? null,
    tenantSlug: row.tenantSlug ?? null,
  };
}

/**
 * Take a domain for the duration of a signup, before any Neon project exists.
 *
 * Returns false when another signup holds it. The insert is the lock: the
 * primary key rejects the second writer, so this is safe against two people
 * at one district pressing the button at the same moment. A stale reservation
 * is stolen rather than waited out.
 */
export async function reserveDomain(domain: string, email: string): Promise<boolean> {
  const control = getControlDb();
  const now = new Date();
  const inserted = await control
    .insert(tenantDomains)
    .values({ domain, tenantId: null, reservedByEmail: email, reservedAt: now })
    .onConflictDoNothing()
    .returning({ domain: tenantDomains.domain });
  if (inserted.length > 0) return true;

  // Occupied. Steal it only if it is an expired reservation — a row with a
  // tenant is a real district and is never overwritten here.
  const stolen = await control
    .update(tenantDomains)
    .set({ reservedByEmail: email, reservedAt: now })
    .where(
      and(
        eq(tenantDomains.domain, domain),
        isNull(tenantDomains.tenantId),
        lt(tenantDomains.reservedAt, new Date(now.getTime() - DOMAIN_RESERVATION_MS))
      )
    )
    .returning({ domain: tenantDomains.domain });
  return stolen.length > 0;
}

/** Bind a reserved domain to the district that was just provisioned. */
export async function claimDomain(domain: string, tenantId: string): Promise<void> {
  const control = getControlDb();
  await control
    .update(tenantDomains)
    .set({ tenantId, claimedAt: new Date() })
    .where(eq(tenantDomains.domain, domain));
}

/**
 * Drop a reservation whose signup failed.
 *
 * Scoped to rows with no tenant so a bug in an error path can never delete a
 * live district's claim and reopen the duplicate-district hole.
 */
export async function releaseDomainReservation(domain: string): Promise<void> {
  const control = getControlDb();
  await control
    .delete(tenantDomains)
    .where(and(eq(tenantDomains.domain, domain), isNull(tenantDomains.tenantId)));
}

/** Districts currently on the FREE plan — the number the fleet ceiling caps. */
export async function countFreeTenants(): Promise<number> {
  const control = getControlDb();
  const rows = await control
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.plan, "FREE"));
  return rows.length;
}
