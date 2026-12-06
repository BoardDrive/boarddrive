/**
 * The control-DB side of billing: `tenant_billing`, and the one write that
 * actually changes what a district can do — `tenants.plan`.
 *
 * Everything here is keyed by an explicit `tenantId`. Billing runs from
 * webhooks and platform-admin routes as often as it runs inside a district's
 * request, so there is no ambient tenant context to lean on.
 */
import { eq } from "drizzle-orm";
import { getControlDb } from "@/lib/db/control";
import { tenantBilling, tenants } from "@/lib/db/control-schema";
import { clearTenantCache } from "@/lib/tenant";
import { getTenantDb } from "@/lib/db/tenant-db";
import { clearSettingsCache } from "@/lib/settings";
import { systemActor } from "@/lib/settings-audit";
import { writeTenantSettings } from "@/lib/settings-audit-server";
import type { Plan } from "@/lib/types";
import { planClears } from "@/lib/features";

/**
 * Capabilities switched on the moment a district first gains the Pro add-on.
 *
 * Pro buys AI, but a toggle a district never touched stays at its registry
 * default (or, for `showGenerateNarrative`, at the "false" provisioning sets
 * it to — see NEW_DISTRICT_TOOLS_CONFIG) even after the plan clears the
 * floor. Left alone, upgrading paid for four tools that stayed invisible
 * until a superuser found each one in Settings. This runs once, on the
 * transition into a Pro-carrying plan, so a superuser who deliberately turns one back off
 * later is not overridden by a renewal webhook re-applying the same plan.
 */
const PRO_UPGRADE_TOOLS: readonly string[] = [
  "aiAttachmentSummaryEnabled", // AI attachment summaries
  "showGenerateNarrative", // AI Minute Maker
  "aiMeetingFeedbackEnabled", // AI Quality Review
  "aiMinutesReviewEnabled", // AI Minutes Review
];

/**
 * Turn on PRO_UPGRADE_TOOLS in the district's own settings table.
 *
 * Non-fatal: the plan change itself already committed in the control DB by
 * the time this runs, and a tenant-DB hiccup here must not read back as a
 * failed upgrade. Logged and swallowed, same as other non-fatal side effects
 * in this codebase (e.g. Drive folder creation).
 */
async function enableProUpgradeTools(tenantId: string): Promise<void> {
  try {
    const db = await getTenantDb(tenantId);
    // Audited: this flips AI switches nobody in the district clicked, which is
    // exactly the change a district later asks "who turned that on?" about.
    await writeTenantSettings(
      db,
      PRO_UPGRADE_TOOLS.map((key) => [key, "true"] as const),
      systemActor("Plan upgrade"),
      "billing_upgrade",
    );
    clearSettingsCache();
  } catch (err) {
    console.error(`[billing/state] failed to enable Pro-upgrade tools for tenant ${tenantId}:`, err);
  }
}

/**
 * Does moving from `previous` to `next` give the district the Pro add-on?
 *
 * True on the transition into any Pro-carrying plan (PRO today, CORE_PRO /
 * CORE_PORTAL_PRO once billing sells add-ons). Moving between two plans that
 * both carry Pro is not a new grant, so a renewal or a Portal change does not
 * re-enable tools a superuser deliberately switched off.
 */
export function gainsProAddOn(previous: string | null | undefined, next: Plan): boolean {
  return planClears(next, "PRO") && !planClears(previous, "PRO");
}

export type BillingRecord = typeof tenantBilling.$inferSelect;
type BillingPatch = Partial<Omit<BillingRecord, "tenantId" | "createdAt" | "updatedAt">>;

export async function getBillingRecord(tenantId: string): Promise<BillingRecord | null> {
  const rows = await getControlDb()
    .select()
    .from(tenantBilling)
    .where(eq(tenantBilling.tenantId, tenantId))
    .limit(1);
  return rows[0] ?? null;
}

/** Insert-or-update the district's billing row. Only the fields passed are touched. */
export async function saveBillingRecord(
  tenantId: string,
  patch: BillingPatch
): Promise<BillingRecord> {
  const [row] = await getControlDb()
    .insert(tenantBilling)
    .values({ tenantId, ...patch })
    .onConflictDoUpdate({
      target: tenantBilling.tenantId,
      set: { ...patch, updatedAt: new Date() },
    })
    .returning();
  return row;
}

/** Find the district a Stripe customer belongs to. The webhook's way in. */
export async function tenantIdForCustomer(customerId: string): Promise<string | null> {
  const rows = await getControlDb()
    .select({ tenantId: tenantBilling.tenantId })
    .from(tenantBilling)
    .where(eq(tenantBilling.stripeCustomerId, customerId))
    .limit(1);
  return rows[0]?.tenantId ?? null;
}

/**
 * Move a district onto a plan.
 *
 * This is the write that grants or removes capabilities, so it is deliberately
 * the only one: `tenants.plan` is what `planClears()` reads, and nothing about
 * billing may reach a feature gate except through this line.
 *
 * Refuses when the district's tier has been pinned by a platform admin
 * (`plan_locked`). Nothing needs it today — every district is on a self-serve
 * tier — but it is what makes the first negotiated arrangement safe: a district
 * invoiced outside self-serve would otherwise be quietly demoted to whatever
 * their dormant subscription says the next time Stripe mentioned it.
 */
export async function applyPlan(tenantId: string, plan: Plan): Promise<boolean> {
  const record = await getBillingRecord(tenantId);
  if (record?.planLocked) {
    console.warn(
      `[billing/state] plan is pinned for tenant ${tenantId}; ignoring Stripe-driven change to ${plan}`
    );
    return false;
  }
  const [previous] = await getControlDb()
    .select({ plan: tenants.plan })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  await getControlDb()
    .update(tenants)
    .set({ plan, updatedAt: new Date() })
    .where(eq(tenants.id, tenantId));
  // The plan travels in a signed proxy header resolved from a cached tenant
  // row; without this the district keeps the old tier for up to a minute after
  // paying for the new one.
  clearTenantCache();
  if (gainsProAddOn(previous?.plan, plan)) {
    await enableProUpgradeTools(tenantId);
  }
  return true;
}
