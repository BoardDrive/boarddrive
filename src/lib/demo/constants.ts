/**
 * The no-login agenda-builder demo.
 *
 * A visitor can open /demo and use the real agenda editor — the same
 * components a signed-in district gets — against an agenda that lives entirely
 * in their own browser. View opens the immersive agenda reader on that same
 * data. Nothing is written to any database, no session is
 * created, and no API route in this app is ever reached.
 *
 * How that works: every data call the editor makes goes through
 * `createApi(tenantSlug)`, which builds `${prefix}/api/...`. The demo renders
 * inside a RoleProvider whose `tenantSlug` is "demo", so every one of those
 * URLs starts with `/demo/api/`. A fetch shim installed by the demo layout
 * (see ./shim.ts) owns exactly that prefix and answers from an in-memory store.
 *
 * The prefix is the safety property, not a convention: "demo" is a
 * RESERVED_PATH, so the proxy never resolves it as a district slug and never
 * signs a tenant context for it. If the shim ever misses a path, the request
 * falls through to Next and 404s against a route tree that has no API under
 * /demo — it cannot reach a real tenant's data, because there is no tenant.
 */

/** Slug handed to RoleProvider — makes every editor fetch `/demo/api/...`. */
export const DEMO_SLUG = "demo";

/** URL prefix the shim owns. Everything under it is answered locally. */
export const DEMO_API_PREFIX = `/${DEMO_SLUG}/api/`;

/** The seeded meeting's id. Stable so /demo can redirect straight to it. */
export const DEMO_MEETING_ID = "demo-meeting-regular";

/** Past meetings the seed carries, so "clone from" has something to offer. */
export const DEMO_PAST_MEETING_ID = "demo-meeting-past";

/** localStorage key holding the visitor's working copy. */
export const DEMO_STORAGE_KEY = "boarddrive.demo.v1";

/**
 * Bumped whenever the stored shape changes. A saved agenda from an older
 * build is discarded rather than migrated — it is a demo, and rendering the
 * editor against a payload it no longer understands is the one failure mode
 * that would look like the product is broken.
 */
/** Bumped when the seed gained public/private files with AI copy (v3). */
export const DEMO_SCHEMA_VERSION = 3;

/** District name shown in the demo's chrome. Deliberately fictional. */
export const DEMO_DISTRICT_NAME = "Riverbend Community School District";

/** Fictional district mark for the demo sidebar (public/demo/riverbend-logo.svg). */
export const DEMO_BRAND_LOGO = "/demo/riverbend-logo.svg";

/**
 * Whether a URL belongs to the demo.
 *
 * One definition, because three places have to agree: the proxy (which lets
 * the demo through unauthenticated), the app chrome (which draws the real
 * sidebar with inert links and the full-width Demo strip), and the shim's
 * prefix above. A district can never own these paths — "demo" is a
 * RESERVED_PATH — so matching on the first segment is exact.
 */
export function isDemoPath(pathname: string): boolean {
  return pathname === `/${DEMO_SLUG}` || pathname.startsWith(`/${DEMO_SLUG}/`);
}
