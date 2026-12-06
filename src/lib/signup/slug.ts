/**
 * Slug suggestions for a district signing itself up.
 *
 * A slug is permanent — it is in every URL the district ever hands out — and a
 * secretary is not the person who should be inventing URL-safe identifiers
 * under time pressure. So the wizard proposes three, derived from the district
 * name three different ways, and lets them type their own as a fourth option:
 *
 *   "Highland Park 115"  →  highland | hp115 | highland-park
 *
 *   1. the first word          — shortest thing anyone would say out loud
 *   2. initials, numbers kept  — how districts write themselves on letterhead
 *   3. the first two words     — unambiguous when the first word is common
 *
 * Rule 2 keeps numeric words whole rather than reducing them to a digit,
 * because the number IS the district's name in Illinois ("District 300" is
 * cusd300, not cd3).
 *
 * Availability is not decided here — these are candidates, and the signup
 * route resolves them against the registry (see `resolveSlugCandidates`).
 */
import { MAX_TENANT_SLUG_LENGTH, RESERVED_PATHS, SLUG_RE } from "@/lib/auth-tenant";

/**
 * Force an arbitrary string into the canonical slug shape, or null when
 * nothing usable survives.
 *
 * Kept deliberately strict rather than clever: the output must satisfy
 * SLUG_RE, because that same regex is what the proxy matches the first path
 * segment against. A slug that fails it is a district that cannot be routed.
 */
export function sanitizeSlug(raw: string): string | null {
  const slug = raw
    .toLowerCase()
    .normalize("NFKD")
    // Drop accents rather than the letters carrying them: "Peña" → "pena".
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_TENANT_SLUG_LENGTH)
    // A trailing hyphen can reappear after the length cut.
    .replace(/-+$/g, "");

  if (!slug || !SLUG_RE.test(slug)) return null;
  return slug;
}

/** Words of a district name, lowercased, punctuation dropped. */
function words(districtName: string): string[] {
  return districtName
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Up to three slug candidates for a district name, in the order the wizard
 * should offer them. Deduplicated — a one-word district name collapses all
 * three rules onto the same string, and offering it three times reads as a
 * bug.
 */
export function slugCandidates(districtName: string): string[] {
  const parts = words(districtName);
  if (parts.length === 0) return [];

  const firstWord = parts[0];

  // Initials, with numeric words kept whole: ["community","unit","school",
  // "district","300"] → "cusd300".
  //
  // Only offered for a multi-word name. "Wheaton" reduces to "w", which is not
  // a web address anyone would choose and reads as a glitch next to the two
  // sensible suggestions beside it.
  const initials =
    parts.length > 1 ? parts.map((w) => (/^\d+$/.test(w) ? w : w[0])).join("") : "";

  const firstTwo = parts.slice(0, 2).join("-");

  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of [firstWord, initials, firstTwo]) {
    if (!candidate) continue;
    const slug = sanitizeSlug(candidate);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
  }
  return out;
}

/**
 * Why a slug cannot be used, or null when it is fine to offer.
 *
 * Shape checks only — availability needs the registry and lives in the route.
 * Returned verbatim to the client, so the messages name the rule rather than
 * saying "invalid".
 */
export function slugShapeError(slug: string): string | null {
  if (!slug) return "Choose a web address for your organization.";
  if (slug.length > MAX_TENANT_SLUG_LENGTH) {
    return `Must be ${MAX_TENANT_SLUG_LENGTH} characters or fewer.`;
  }
  if (!SLUG_RE.test(slug)) {
    return "Use lowercase letters, numbers and hyphens, starting with a letter or number.";
  }
  if (RESERVED_PATHS.has(slug)) return "That address is reserved. Try another.";
  return null;
}

/**
 * Make a candidate unique against slugs already in use by appending -2, -3, …
 *
 * Truncates the stem so the suffix always fits inside MAX_TENANT_SLUG_LENGTH —
 * a slug that overflows the cap would be rejected by the very route that
 * suggested it. Gives up after 99 tries and returns null rather than looping.
 */
export function disambiguateSlug(candidate: string, taken: ReadonlySet<string>): string | null {
  const isFree = (s: string) => !taken.has(s) && !RESERVED_PATHS.has(s);
  if (isFree(candidate)) return candidate;

  for (let n = 2; n < 100; n++) {
    const suffix = `-${n}`;
    const stem = candidate.slice(0, MAX_TENANT_SLUG_LENGTH - suffix.length).replace(/-+$/g, "");
    const next = `${stem}${suffix}`;
    if (isFree(next)) return next;
  }
  return null;
}
