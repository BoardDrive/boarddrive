import { NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { requireRole } from "@/lib/api-auth";
import { getControlDb } from "@/lib/db/control";
import { tenants, tenantBilling } from "@/lib/db/control-schema";
import { eq } from "drizzle-orm";
import { clearTenantCache } from "@/lib/tenant";
import { evictTenantPool } from "@/lib/db/tenant-db";
import { deleteNeonProject } from "@/lib/neon/api";
import { tenantStatusEnum } from "@/lib/db/control-schema";
import { assignablePlanLabels } from "@/lib/config";
import { getServiceAccountInfo } from "@/lib/google/tenant-service-account";

// Plans come from `assignablePlanLabels` — Free and the add-on bundles, which
// is what the product sells — not from the pg
// enum, which by design keeps every plan the product has ever had (see the
// note on `planEnum`). POST /api/admin/tenants has always validated this way;
// this route did not, so a platform admin could PUT a tenant onto `ENTERPRISE`
// — retired, unlabelled, and rendered with the fallback badge — when they
// could not create one. Since the pricing restructure that is no longer a
// cosmetic difference: ENTERPRISE clears the Pro floor, so the drift silently
// granted a district AI.
//
// Statuses stay enum-derived; every `tenant_status` value is one the product
// ships.
const VALID_PLANS: string[] = Object.keys(assignablePlanLabels);
const VALID_STATUSES: string[] = [...tenantStatusEnum.enumValues];

// PUT /api/admin/tenants/[tenantId] - Update a tenant
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { tenantId } = await params;
  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  const db = getControlDb();

  if (body.name !== undefined) updates.name = String(body.name).trim();
  if (body.status !== undefined) {
    if (!VALID_STATUSES.includes(body.status)) {
      return NextResponse.json({ error: "Invalid status." }, { status: 400 });
    }
    updates.status = body.status;
  }
  if (body.plan !== undefined) {
    if (!VALID_PLANS.includes(body.plan)) {
      return NextResponse.json({ error: "Invalid plan." }, { status: 400 });
    }

    // The Stripe subscription is the source of truth for the plan, so a hand-set
    // tier only holds where no subscription will contradict it. For a district
    // that has one, this write looked like it worked and then silently reverted:
    // the next `invoice.paid` or `subscription.updated` event re-reads the live
    // subscription and applyPlan() writes whatever Stripe says. Pinning the
    // district (plan_locked, via PUT /api/platform/billing/tenants/[tenantId])
    // is what makes applyPlan stand down, and is the supported way to hold a
    // negotiated tier.
    const [billing] = await db
      .select({
        stripeSubscriptionId: tenantBilling.stripeSubscriptionId,
        planLocked: tenantBilling.planLocked,
      })
      .from(tenantBilling)
      .where(eq(tenantBilling.tenantId, tenantId))
      .limit(1);

    if (billing?.stripeSubscriptionId && !billing.planLocked) {
      return NextResponse.json(
        {
          error:
            "This district has a live Stripe subscription, which decides its plan — a plan set here would be reverted by the next webhook. Change the plan from the district's billing page, or pin the district first.",
        },
        { status: 409 }
      );
    }

    updates.plan = body.plan;
  }

  if (body.slug !== undefined) {
    const normalizedSlug = String(body.slug)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "");

    if (normalizedSlug.length < 2) {
      return NextResponse.json(
        { error: "Slug must be at least 2 characters." },
        { status: 400 }
      );
    }

    const existing = await db.query.tenants.findFirst({
      where: (t, { eq: e, and, ne }) =>
        and(e(t.slug, normalizedSlug), ne(t.id, tenantId)),
    });

    if (existing) {
      return NextResponse.json(
        { error: `Slug "${normalizedSlug}" is already taken.` },
        { status: 409 }
      );
    }

    updates.slug = normalizedSlug;
  }

  const [updated] = await db
    .update(tenants)
    .set(updates)
    .where(eq(tenants.id, tenantId))
    .returning();

  if (!updated) {
    return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
  }

  clearTenantCache();
  // Suspension takes effect for new requests once caches expire (≤60s);
  // dropping the pool forces in-flight instances to re-resolve immediately.
  if (updated.status === "SUSPENDED") {
    await evictTenantPool(tenantId);
  }
  // Mirror GET's column allowlist — never return the encrypted connection string.
  const { connectionStringEncrypted: _, ...safeTenant } = updated;
  return NextResponse.json({ data: safeTenant });
}

// DELETE /api/admin/tenants/[tenantId] - Delete a tenant AND its database
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const { tenantId } = await params;
  const db = getControlDb();

  const tenant = await db.query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
  });
  if (!tenant) {
    return NextResponse.json({ error: "Tenant not found." }, { status: 404 });
  }

  // Refuse to delete a district with a Stripe subscription on record.
  // Deleting never touches Stripe — it only removes rows here — so the
  // subscription keeps renewing and charging the card on file regardless.
  // `tenant_billing` cascades on this row's delete (see the FK in
  // control-schema.ts), which would also throw away the only local pointer
  // to which Stripe subscription needs cancelling. Same precondition the
  // plan-write guard above uses, and deliberately not overridden by
  // `planLocked`: a pinned tier says nothing about whether Stripe is still
  // billing a dormant self-serve subscription underneath it.
  const [billingForDelete] = await db
    .select({ stripeSubscriptionId: tenantBilling.stripeSubscriptionId })
    .from(tenantBilling)
    .where(eq(tenantBilling.tenantId, tenantId))
    .limit(1);
  if (billingForDelete?.stripeSubscriptionId) {
    return NextResponse.json(
      {
        error:
          "This district has a Stripe subscription on record. Cancel it from the district's billing page or the Stripe dashboard first — deleting the district does not stop billing, and would remove the only record of which subscription to cancel.",
      },
      { status: 409 }
    );
  }

  // Refuse to delete a district that still has a dedicated GCP service
  // account on record. Once this registry row is gone, getServiceAccountInfo
  // has nothing left to look the account up by — cleaning it up in GCP
  // becomes something a platform admin has to remember to do by hand, traced
  // by nothing. The "Remove" action in the district's Drive Service Account
  // panel deletes the GCP side FIRST and only clears this row's reference
  // once that succeeds (see its route), so requiring it to run before this
  // guarantees the account is always gone from GCP before its only pointer
  // can disappear — not just best-effort, an actual precondition.
  const existingAccount = await getServiceAccountInfo(tenantId);
  if (existingAccount) {
    return NextResponse.json(
      {
        error:
          `This district still has a dedicated Drive service account (${existingAccount.clientEmail}). ` +
          "Remove it from the Drive Service Account panel before deleting the district.",
      },
      { status: 409 }
    );
  }

  await evictTenantPool(tenantId);

  // Empty the district's hosted files BEFORE anything else, and abort if that
  // fails — the registry row stays so the delete can retry, and a failure can
  // never leave student files behind a district that is gone.
  //
  // The bucket lives inside the district's Neon project, so deleting the
  // project should take the files with it. This does not rely on that: Neon
  // refuses to delete a non-empty *bucket*, and does not document what a
  // project delete does to one, so the files are removed explicitly. A local
  // tenant's bucket is shared and outlives any one tenant, which needs this
  // regardless.
  const { tenantHostedStorageAvailable, tenantStore, evictTenantStore } = await import(
    "@/lib/storage/tenant-store"
  );
  const { tenantPrefix } = await import("@/lib/storage/paths");
  if (await tenantHostedStorageAvailable(tenantId)) {
    try {
      await (await tenantStore(tenantId)).deletePrefix(tenantPrefix(tenantId));
    } catch (err) {
      console.error("[/api/admin/tenants] Hosted file prefix delete failed:", err);
      return NextResponse.json(
        { error: "Failed to delete hosted files for this district. Try again." },
        { status: 500 }
      );
    }
  }
  evictTenantStore(tenantId);

  // Delete the Neon project FIRST — if this fails we keep the registry row so
  // the orphaned project is still discoverable and deletion can be retried.
  if (tenant.neonProjectId) {
    try {
      await deleteNeonProject(tenant.neonProjectId);
    } catch (err) {
      console.error("[/api/admin/tenants] Neon project deletion failed:", err);
      return NextResponse.json(
        { error: "Failed to delete the tenant's database project. Try again." },
        { status: 500 }
      );
    }
  }

  await db.delete(tenants).where(eq(tenants.id, tenantId));

  clearTenantCache();
  return NextResponse.json({ success: true });
}
