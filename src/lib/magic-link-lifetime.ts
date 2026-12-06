/**
 * How long an admin-sent sign-in link stays valid.
 *
 * This was a hardcoded 24 hours in `src/ee/auth/send-magic-link.ts`. Districts
 * that mail links the morning of a meeting were fine; ones that send the Friday
 * before a Tuesday meeting had every link expire before anyone clicked it.
 *
 * The choice is deliberately three fixed values rather than a free number. A
 * sign-in link is a standing credential with no revocation path — nothing in
 * the app kills a minted token early, so the lifetime IS the exposure window.
 * A ceiling of 72 hours keeps that window inside a long weekend; an open text
 * field invites someone to type 90 and hand out three-month credentials.
 *
 * Client-safe: no server-only imports, so the settings UI can render the
 * options from the same list the mailer enforces.
 */

export const MAGIC_LINK_LIFETIME_CHOICES = [24, 48, 72] as const;

export type MagicLinkLifetimeHours = (typeof MAGIC_LINK_LIFETIME_CHOICES)[number];

/** What a district gets when it has never touched the setting — today's value,
 *  so nothing changes for anyone until they opt into longer. */
export const DEFAULT_MAGIC_LINK_LIFETIME_HOURS: MagicLinkLifetimeHours = 24;

export const MAGIC_LINK_LIFETIME_SETTING_KEY = "magicLinkLifetimeHours";

export function isMagicLinkLifetimeHours(value: number): value is MagicLinkLifetimeHours {
  return (MAGIC_LINK_LIFETIME_CHOICES as readonly number[]).includes(value);
}

/**
 * Resolve a stored setting value to a lifetime in hours.
 *
 * Fails closed to the 24-hour default: an unparseable, out-of-range or absent
 * value must never widen the window. A district cannot end up with a longer
 * lifetime than it explicitly chose because a row got corrupted.
 */
export function parseMagicLinkLifetimeHours(raw: unknown): MagicLinkLifetimeHours {
  if (typeof raw !== "string" && typeof raw !== "number") {
    return DEFAULT_MAGIC_LINK_LIFETIME_HOURS;
  }
  const parsed = typeof raw === "number" ? raw : Number(raw.trim());
  if (!Number.isFinite(parsed) || !isMagicLinkLifetimeHours(parsed)) {
    return DEFAULT_MAGIC_LINK_LIFETIME_HOURS;
  }
  return parsed;
}

export function magicLinkLifetimeMs(hours: MagicLinkLifetimeHours): number {
  return hours * 60 * 60 * 1000;
}

/** "24 hours" / "48 hours" — used in the email body and the settings label, so
 *  the copy can never claim a window the token doesn't actually have. */
export function magicLinkLifetimeLabel(hours: MagicLinkLifetimeHours): string {
  return `${hours} hours`;
}
