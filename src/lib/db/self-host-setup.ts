/**
 * First-run switches for a self-hosted district, run by the container
 * entrypoint (docker/entrypoint.sh). Each step is opt-in by env var and only
 * ever turns something ON, through `writeTenantSettings` so the change shows in
 * the district's settings history as "Self-host setup".
 *
 *   BOARDDRIVE_ENABLE_AI_SUMMARIES=true
 *     Grants the item-summaries beta to the default district (the platform
 *     grant that /platform/tenants → Manage → Beta features sets) and switches
 *     on the district's AI master switch, AI item summaries and the summary PDF.
 *
 * It applies on EVERY start while the variable is set, so a district that later
 * switches the feature off in Settings would find it back on after a restart.
 * Unset the variable once it has run.
 */
import { eq } from "drizzle-orm";
import { getControlDb } from "./control";
import { tenants } from "./control-schema";
import { getTenantDb, closeAllTenantPools } from "./tenant-db";
import { writeTenantSettings } from "@/lib/settings-audit-server";
import { systemActor } from "@/lib/settings-audit";
import { clearTenantCache } from "@/lib/tenant";
import { clearSettingsCache } from "@/lib/settings";

async function main() {
  if (process.env.BOARDDRIVE_ENABLE_AI_SUMMARIES !== "true") {
    console.log("[self-host-setup] nothing requested");
    return;
  }
  const slug = process.env.DEFAULT_TENANT_SLUG ?? "board";
  const control = getControlDb();
  const tenant = await control.query.tenants.findFirst({ where: eq(tenants.slug, slug) });
  if (!tenant) {
    console.log(`[self-host-setup] district "${slug}" not found yet — skipping`);
    return;
  }

  const BETA = "aiItemSummaryEnabled";
  if (!tenant.betaFeatures.includes(BETA)) {
    await control
      .update(tenants)
      .set({ betaFeatures: [...tenant.betaFeatures, BETA] })
      .where(eq(tenants.id, tenant.id));
  }

  const db = await getTenantDb(tenant.id);
  const { changed } = await writeTenantSettings(
    db,
    [
      ["aiEnabled", "true"],
      ["aiItemSummaryEnabled", "true"],
      ["showSummary", "true"],
    ],
    systemActor("Self-host setup"),
    "self_host_setup",
  );
  clearTenantCache();
  clearSettingsCache();
  console.log(
    `[self-host-setup] AI item summaries on for "${slug}"` +
      (changed.length ? ` (changed: ${changed.join(", ")})` : " (already on)")
  );
}

main()
  .then(async () => {
    await closeAllTenantPools();
    process.exit(0);
  })
  .catch((err) => {
    console.error("[self-host-setup] failed:", err);
    process.exit(1);
  });
