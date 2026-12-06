/**
 * How much of a district's archive anonymous visitors see.
 *
 *   hidden — nothing. The default: a district opts IN to publishing.
 *   pdf    — meeting tiles (date, title) and each meeting's public agenda PDF.
 *            Nothing else: no agenda pages, attachments, minutes or search.
 *   full   — the Public Portal: agenda pages, item detail, public attachments,
 *            approved minutes and search.
 *
 * Signed-in users are not affected by any of this; the mode only answers what
 * an ANONYMOUS caller may reach. Design: docs/addon-pricing.md §4.
 *
 * This module is pure and client-safe. The server resolver that reads the
 * stored value is `getPublicArchiveMode()` in db/queries.ts.
 */
import { planClears } from "@/lib/features";

export const PUBLIC_ARCHIVE_MODES = ["hidden", "pdf", "full"] as const;
export type PublicArchiveMode = (typeof PUBLIC_ARCHIVE_MODES)[number];

/** The tenant settings key. */
export const PUBLIC_ARCHIVE_MODE_KEY = "publicArchiveMode";

const RANK: Record<PublicArchiveMode, number> = { hidden: 0, pdf: 1, full: 2 };

export function isPublicArchiveMode(value: unknown): value is PublicArchiveMode {
  return typeof value === "string" && (PUBLIC_ARCHIVE_MODES as readonly string[]).includes(value);
}

/**
 * The district's chosen mode, from its stored rows.
 *
 * `publicArchiveMode` wins when it holds a valid value. A district that has
 * never saved it falls back to the old yes/no switch, `hideFromPublic`:
 * `"false"` (archive public) reads as `full`, anything else — including unset,
 * the long-standing default — as `hidden`. That fallback IS the migration:
 * nothing is backfilled, and a district keeps exactly what it had until it
 * next saves the setting.
 *
 * An unparseable `publicArchiveMode` row falls back the same way rather than
 * to `full`, so a corrupt value can never widen what is public.
 */
export function storedArchiveMode(
  mode: string | null | undefined,
  legacyHideFromPublic: string | null | undefined,
  plan?: string | null,
): PublicArchiveMode {
  if (isPublicArchiveMode(mode)) return mode;
  // LITE's archive was never public, whatever its old switch held (a
  // "visible" row can survive from a time on DEFAULT). Until the district
  // chooses a mode itself, it keeps exactly that.
  if (plan === "LITE") return "hidden";
  return legacyHideFromPublic === "false" ? "full" : "hidden";
}

/**
 * The most a plan allows anonymous visitors to see.
 *
 * `full` needs the Public Portal add-on. FREE may choose `full`, but it then
 * applies to the district's one released meeting only — that per-meeting cut
 * is made by `getPublicArchiveMode(meetingId)` in db/queries.ts, since it
 * needs the database. Every other plan without the Portal — CORE, CORE_PRO,
 * LITE, and an unknown or absent plan (which reads as CORE) — is capped at
 * `pdf`.
 */
export function maxArchiveMode(plan: string | null | undefined): PublicArchiveMode {
  if (plan === "FREE") return "full";
  return planClears(plan, "PORTAL") ? "full" : "pdf";
}

/**
 * What actually applies: the district's choice, capped by its plan.
 *
 * Nothing is rewritten when the plan changes. A Core district that stored
 * `full` reads as `pdf`, and buying the Portal again restores `full` without a
 * visit to Settings.
 */
export function effectiveArchiveMode(
  stored: PublicArchiveMode,
  plan: string | null | undefined,
): PublicArchiveMode {
  const cap = maxArchiveMode(plan);
  return RANK[stored] <= RANK[cap] ? stored : cap;
}

/**
 * What an anonymous visitor is asking for.
 *
 *   listing — the archive's tiles (title, date, status).
 *   pdf     — a meeting's public agenda PDF.
 *   full    — anything else: agenda pages, items, attachments, minutes,
 *             search. The default, so a route that names nothing gets the
 *             strictest answer.
 */
export type PublicSurface = "listing" | "pdf" | "full";

/** May an anonymous caller reach `surface` under `mode`? */
export function anonymousMayReach(mode: PublicArchiveMode, surface: PublicSurface): boolean {
  if (mode === "hidden") return false;
  if (mode === "full") return true;
  return surface === "listing" || surface === "pdf";
}

/**
 * The value written to the old `hideFromPublic` key alongside every
 * `publicArchiveMode` write.
 *
 * Older deployments (previews, a rollback) read the same tenant databases and
 * know only the old switch. Keeping it in step means a rollback can never
 * show more than the district chose: only `full` → "false". `pdf` → "true",
 * because an older build has no PDF-only mode and its only alternative is the
 * whole archive; hiding is the narrower of the two.
 */
export function legacyHideFromPublicFor(mode: PublicArchiveMode): "true" | "false" {
  return mode === "full" ? "false" : "true";
}

/**
 * Keep the two public-visibility keys in step in a settings batch — on the
 * server, whatever the client sent.
 *
 *   - `publicArchiveMode` present: `hideFromPublic` is overwritten with
 *     `legacyHideFromPublicFor(mode)`, so a client that sends a mode alone (or
 *     a contradicting old switch) cannot leave older deployments reading a
 *     wider archive than the district chose.
 *   - only `hideFromPublic` present (a client that predates the three-way
 *     mode): the mode is written to match — "false" → full, "true" → hidden.
 *
 * Values that are not valid are left for the settings route's validation to
 * refuse. Order of the other entries is kept.
 */
export function alignPublicArchiveKeys(entries: [string, string][]): [string, string][] {
  const mode = entries.find(([key]) => key === PUBLIC_ARCHIVE_MODE_KEY)?.[1];
  const legacy = entries.find(([key]) => key === "hideFromPublic")?.[1];
  if (isPublicArchiveMode(mode)) {
    return [
      ...entries.filter(([key]) => key !== "hideFromPublic"),
      ["hideFromPublic", legacyHideFromPublicFor(mode)],
    ];
  }
  if (mode === undefined && (legacy === "true" || legacy === "false")) {
    return [...entries, [PUBLIC_ARCHIVE_MODE_KEY, legacy === "false" ? "full" : "hidden"]];
  }
  return entries;
}
