import "server-only";

import { asc } from "drizzle-orm";

import { getAuthUser } from "@/lib/api-auth";
import { settings, users } from "@/lib/db/schema";
import { getTenantDb, type TenantDatabase } from "@/lib/db/tenant-db";
import { MINUTES_HEADER_IMAGE_SETTING_KEY } from "@/lib/minutes/header-image";

/**
 * The tenant's settings table as the admin UI consumes it: a flat key→value
 * map, plus the corrections the raw rows don't carry.
 *
 * Shared by `GET /api/settings` and by the settings pages' server components,
 * so a page that seeds itself on the server and one that falls back to the
 * fetch cannot disagree about what a district's settings are. Everything a
 * caller needs beyond the rows themselves belongs here rather than in either
 * caller.
 */
export async function buildSettingsSnapshot(
  db: TenantDatabase
): Promise<Record<string, string>> {
  const rows = await db.select().from(settings);
  const data: Record<string, string> = {};
  for (const row of rows) {
    data[row.key] = row.value;
  }

  // Auto-derive districtName from the first tenant member's email domain if not set
  if (!data.districtName) {
    try {
      const firstUser = await db
        .select({ email: users.email })
        .from(users)
        .orderBy(asc(users.createdAt))
        .limit(1);
      const firstUserEmail = firstUser[0]?.email ?? null;
      if (firstUserEmail) {
        const domain = firstUserEmail.split("@")[1] ?? "";
        const baseName = domain.split(".")[0] ?? "";
        data.districtName = baseName
          .replace(/-/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase());
      }
    } catch {
      // Non-fatal — leave districtName empty if derivation fails
    }
  }

  return data;
}

/**
 * Server-component entry point: the same snapshot `GET /api/settings` returns,
 * resolved during the render that produces the page instead of in a fetch the
 * browser can only start once the page's JavaScript has arrived and mounted.
 *
 * Returns `null` — never throws — when this session may not have the settings
 * (wrong role, no tenant context) or the read fails. The client component
 * treats `null` as "seed from defaults and fetch", so it keeps its own access
 * check and its own retry affordance: this is a head start, not a gate. The
 * gate is still `requireRole` on the route.
 *
 * Uses `getAuthUser()` rather than the session role for the same reason the
 * other admin pages do — the JWT's role claim is only refreshed every
 * ROLE_REFRESH_TTL_MS, and this reads the user's row in the tenant database.
 * `getAuthUser()` is request-cached, so the shell's own resolution pays for it.
 */
export async function loadSettingsSnapshot(
  options?: {
    /**
     * Include the `brandLogo` row. Off by default, and even then only honoured
     * when the shell has not already sent it — see stripBrandLogo below. Only
     * the branding card on the meeting settings page renders it.
     */
    withBrandLogo?: boolean;
  }
): Promise<Record<string, string> | null> {
  try {
    const role = (await getAuthUser())?.role ?? "PUBLIC";
    if (role !== "SUPERUSER" && role !== "PLATFORM_ADMIN") return null;

    const db = await getTenantDb();
    const data = await buildSettingsSnapshot(db);

    // brandLogo is the one setting that is not a short string: the branding
    // card stores a 256px PNG inline as a base64 data URI, so it is worth as
    // much as the other 37 keys put together and then some. settings.ts says
    // the same thing about getTenantSettings' explicit key list — "a caller
    // that only wants aiEnabled should not drag a logo across the wire".
    //
    // AppShell already reads it and hands it to RoleProvider, so on a page
    // that renders it the client can take it from useRole() and this would be
    // a second copy in the same payload. The exception is a PLATFORM_ADMIN
    // session, where the shell deliberately strips district branding
    // (effectiveBrandLogo in app-shell.tsx) — nothing else would supply it,
    // and a page seeded without it would save the logo away.
    if (!options?.withBrandLogo || role !== "PLATFORM_ADMIN") {
      delete data.brandLogo;
    }

    // The minutes header image is the same kind of weight (capped at ~260 KB,
    // inline) and only the Minutes Tools header card renders it. That card
    // reads it from the full settings GET when the seed does not carry it, so
    // no server-rendered page ships it in its payload.
    delete data[MINUTES_HEADER_IMAGE_SETTING_KEY];

    return data;
  } catch (err) {
    // Next signals "this render cannot be static" by throwing, and catching
    // that would tell it the opposite — a page that reads one district's
    // settings would then be eligible for the static cache. Let its control
    // flow through; only a real failure falls back.
    if (isFrameworkBailout(err)) throw err;
    console.error("[settings-bootstrap] snapshot failed; falling back to client fetch:", err);
    return null;
  }
}

/**
 * Next and React signal control flow — a static render bailing out on
 * `headers()`, a redirect, a notFound() — by throwing an error carrying a
 * `digest`. None of them mean the settings read failed, and all of them must
 * reach the framework rather than this module's fallback.
 */
function isFrameworkBailout(err: unknown): boolean {
  const digest = (err as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" || typeof digest === "number";
}
