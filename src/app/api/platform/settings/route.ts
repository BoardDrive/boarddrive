import { NextRequest, NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { getControlDb } from "@/lib/db/control";
import { platformSettings } from "@/lib/db/control-schema";
import { requireRole } from "@/lib/api-auth";
import { clearSettingsCache, platformEnvSources } from "@/lib/settings";
import { clearAuthCache } from "@/lib/google/credentials";
import {
  SECRET_SETTING_KEYS,
  SECRET_SET_SENTINEL,
  redactSecretSettings,
} from "@/lib/platform-secrets";
import { rewardSettingError } from "@/lib/help/reward-config";

// GET /api/platform/settings — read all platform-level settings
//
// Secrets are masked on the way out — see src/lib/platform-secrets.ts.
export async function GET() {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const db = getControlDb();
  const rows = await db.select().from(platformSettings);
  return settingsResponse(rows);
}

/**
 * The response both handlers send: saved values (secrets masked) and, under
 * `env`, the settings that come from an environment variable because nothing
 * is saved for them. Without `env` the page showed those as blank or off while
 * the server used them. Secret values never leave: their entry carries the
 * sentinel.
 */
function settingsResponse(rows: { key: string; value: string }[]) {
  const saved = new Set(rows.filter((r) => r.value !== "").map((r) => r.key));
  const env: Record<string, { envVar: string; value: string }> = {};
  for (const [key, src] of Object.entries(platformEnvSources(saved))) {
    env[key] = {
      envVar: src.envVar,
      value: SECRET_SETTING_KEYS.has(key) ? SECRET_SET_SENTINEL : src.value,
    };
  }
  return NextResponse.json(
    { data: redactSecretSettings(rows), env },
    // Credentials-adjacent and per-admin: never let a shared cache hold it.
    { headers: { "Cache-Control": "no-store" } }
  );
}

// PUT /api/platform/settings — upsert platform-level settings
export async function PUT(request: NextRequest) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const db = getControlDb();
  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const entries = Object.entries(body) as [string, string][];

  // The help-video gift card settings decide how much money moves, so bad
  // values are refused here instead of only being clamped where they are read.
  for (const [key, value] of entries) {
    const problem = rewardSettingError(key, String(value));
    if (problem) {
      return NextResponse.json({ error: `${key} ${problem}` }, { status: 400 });
    }
  }

  const now = new Date();
  for (const [key, value] of entries) {
    // The form round-trips whatever GET returned, so an untouched secret field
    // posts the sentinel back. Writing that would overwrite a live credential
    // with the literal string "__SET__" — skip it and keep what is stored.
    if (SECRET_SETTING_KEYS.has(key) && String(value) === SECRET_SET_SENTINEL) {
      continue;
    }
    await db
      .insert(platformSettings)
      .values({ key, value: String(value) })
      .onConflictDoUpdate({
        target: platformSettings.key,
        set: { value: String(value), updatedAt: now },
      });
  }

  clearSettingsCache();
  clearAuthCache();

  const rows = await db.select().from(platformSettings);
  return settingsResponse(rows);
}
