/**
 * The inbound address a district emails agenda items to.
 *
 * Shape: `agenda+<slug>.<token>@<inbound domain>` (the `agenda+` prefix is
 * optional, so `<slug>.<token>@…` works identically). One MX record on one
 * receiving domain therefore serves the whole fleet — the address itself
 * carries the tenant, which is the only thing a webhook has to go on. There is
 * no request context to read `x-tenant-*` from, and `getTenantDb()` rightly
 * throws without one.
 *
 * The token is NOT the authentication. Sender identity is (see intake.ts), and
 * behind that sits the fact that everything this path can produce is a DRAFT
 * item on an unpublished meeting. The token exists so that knowing a district's
 * slug — which is public, it is in every URL — is not enough to reach its
 * intake endpoint at all. It keeps the guessable part of the address off the
 * table; it is not a credential a district should treat as one.
 *
 * Slugs are `[a-z0-9-]` (see the tenants registry), so they cannot contain the
 * separating dot. Splitting on the FIRST dot is therefore unambiguous, and a
 * token containing dots would still round-trip.
 */

export interface IntakeAddress {
  slug: string;
  token: string;
}

/** Matches `tenants.slug`: lowercase alphanumerics and hyphens. */
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,98}[a-z0-9]$|^[a-z0-9]$/;

/** Hex, as issued by `mintIntakeToken`. Length-bounded, not length-fixed, so a
 *  district whose token predates a length change still resolves. */
const TOKEN_RE = /^[a-f0-9]{16,64}$/;

const OPTIONAL_PREFIX = "agenda+";

/**
 * Pull the tenant slug and token out of one recipient address.
 *
 * Returns null for anything that is not shaped like an intake address —
 * including a bare `agenda@…` with no tenant part, which is exactly the address
 * a stranger guesses.
 */
export function parseIntakeAddress(recipient: string): IntakeAddress | null {
  const address = normalizeAddress(recipient);
  if (!address) return null;

  const at = address.lastIndexOf("@");
  if (at <= 0) return null;

  let local = address.slice(0, at);
  if (local.startsWith(OPTIONAL_PREFIX)) local = local.slice(OPTIONAL_PREFIX.length);

  const dot = local.indexOf(".");
  if (dot <= 0) return null;

  const slug = local.slice(0, dot);
  const token = local.slice(dot + 1);
  if (!SLUG_RE.test(slug) || !TOKEN_RE.test(token)) return null;

  return { slug, token };
}

/** The address to show a district in Settings. */
export function buildIntakeAddress(slug: string, token: string, domain: string): string {
  return `${OPTIONAL_PREFIX}${slug}.${token}@${domain.replace(/^@/, "").trim()}`;
}

/**
 * Lowercase and strip a display name: `"Supt. Rivera" <a@b.com>` → `a@b.com`.
 *
 * Mail headers carry addresses in several shapes and every consumer here wants
 * the bare one, so the unwrapping lives in one place.
 */
export function normalizeAddress(raw: string | null | undefined): string {
  if (!raw) return "";
  const value = raw.trim();
  const angled = value.match(/<([^>]+)>/);
  return (angled ? angled[1] : value).trim().toLowerCase();
}

/**
 * The display name in `"Dan Rivera" <dan@lincolnhs.example>`, or null when there is
 * none. Used only for the provenance note on the item — the address is what
 * identifies the sender, and this is what makes the note read like a person
 * rather than a mailbox.
 */
export function displayName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const value = raw.trim();
  const angled = value.indexOf("<");
  if (angled <= 0) return null;
  const name = value.slice(0, angled).trim().replace(/^"|"$/g, "").trim();
  return name || null;
}

/**
 * Split a `To:`/`Cc:` header into bare addresses.
 *
 * Deliberately naive about quoted display names containing commas — it splits
 * on commas and then unwraps each piece, so a name like `"Rivera, Dan"
 * <a@b.com>` yields one junk fragment alongside the real address. Callers look
 * for the ONE fragment that parses as an intake address and ignore the rest, so
 * a junk fragment costs nothing and a full RFC 5322 parser earns nothing.
 */
export function extractAddresses(headerValue: string | string[] | null | undefined): string[] {
  if (!headerValue) return [];
  const parts = Array.isArray(headerValue) ? headerValue : headerValue.split(",");
  return parts.map((p) => normalizeAddress(p)).filter((p) => p.includes("@"));
}

/** Find the intake address among a message's recipients, if there is one. */
export function findIntakeRecipient(
  recipients: Array<string | null | undefined>
): { address: string; parsed: IntakeAddress } | null {
  for (const candidate of recipients.flatMap((r) => extractAddresses(r))) {
    const parsed = parseIntakeAddress(candidate);
    if (parsed) return { address: candidate, parsed };
  }
  return null;
}
