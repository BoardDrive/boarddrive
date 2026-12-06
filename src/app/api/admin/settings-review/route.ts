import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { settings } from "@/lib/db/schema";
import { clearSettingsCache } from "@/lib/settings";
import { SETTINGS_REVIEWED_AT_KEY } from "@/lib/settings-review";

// POST /api/admin/settings-review — "I've reviewed these" on the dashboard's
// settings-review banner. Ends it for every superuser in the district.
//
// Written here rather than through PUT /api/settings: it is a record of an
// action, not a setting anyone edits, so it stays out of
// TENANT_WRITABLE_SETTING_KEYS and off the Settings page. See
// src/lib/settings-review.ts.
export async function POST() {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const db = await getTenantDb();
  const value = new Date().toISOString();
  try {
    await db
      .insert(settings)
      .values({ key: SETTINGS_REVIEWED_AT_KEY, value, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value, updatedAt: new Date() },
      });
  } catch (err) {
    console.error("[/api/admin/settings-review] failed:", err);
    return NextResponse.json({ error: "Could not save" }, { status: 500 });
  }
  clearSettingsCache();

  return NextResponse.json({ status: "success", reviewedAt: value });
}
