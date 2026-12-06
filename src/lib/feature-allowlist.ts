/**
 * Per-user narrowing for a district-level beta capability.
 *
 * A capability in `features.ts` answers one question: may this DISTRICT use
 * X. That is the right shape for a plan-gated feature, and the wrong shape for
 * a beta an admin wants to try on themselves before the secretary sees it.
 * This module adds the second axis — WHICH members of that district see it —
 * without touching the registry's semantics.
 *
 * The two settings compose as a switch and a filter, in that order:
 *
 *   toggle off                  → nobody, whatever the list says
 *   toggle on  + empty list     → everyone in the district
 *   toggle on  + non-empty list → only the listed addresses
 *
 * The list narrows, it never grants: an address listed while the toggle is off
 * still sees nothing. That ordering is what makes the toggle a reliable kill
 * switch — turning it off is always sufficient, with no second field to check.
 *
 * This gates which UI a member is offered, not what the server will accept, so
 * it is deliberately not a security boundary. Every route behind it keeps its
 * own auth, plan, and capability checks.
 */

/** Split a stored list into normalised addresses. Commas, semicolons, and
 *  newlines all separate — an admin pasting from a roster shouldn't have to
 *  care which. Blank entries and casing differences are absorbed. */
export function parseEmailAllowlist(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,;]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

/**
 * Resolve the second axis: given the district's answer (`enabled`) and its
 * allowlist, may THIS member see the feature?
 *
 * Fails closed on a missing email while a list is set: an unidentified caller
 * is not on any list, so it cannot be the listed tester.
 */
export function featureEnabledForUser(
  enabled: boolean,
  allowlistRaw: string | null | undefined,
  userEmail: string | null | undefined
): boolean {
  if (!enabled) return false;
  const allowed = parseEmailAllowlist(allowlistRaw);
  if (allowed.length === 0) return true;
  const email = userEmail?.trim().toLowerCase();
  if (!email) return false;
  return allowed.includes(email);
}

/** Reject obvious junk so a typo surfaces at save time rather than as a
 *  tester who silently never sees the beta. Deliberately loose — this only
 *  has to catch "not an address at all". */
export function invalidAllowlistEntries(raw: string): string[] {
  return parseEmailAllowlist(raw).filter((entry) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(entry));
}
