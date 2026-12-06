import { NextResponse } from "next/server";
import { readJson } from "@/lib/api-helpers";
import { requireRole } from "@/lib/api-auth";
import { getControlDb } from "@/lib/db/control";
import { createTenant } from "@/lib/db/create-tenant";
import { tenantStatusEnum } from "@/lib/db/control-schema";
import { assignablePlanLabels } from "@/lib/config";
import { neonApiConfigured } from "@/lib/neon/api";
import { singleNeonProjectMode } from "@/lib/db/single-project";
import type { Plan } from "@/lib/tenant";
import { MAX_TENANT_SLUG_LENGTH } from "@/lib/auth-tenant";
import { listPlatformTenants } from "@/lib/platform/tenant-list";

// Plans the PRODUCT ships, not values the column can hold. The pg enum is a
// storage detail that legitimately carries plans this build doesn't know: the
// control DB is shared across deploys, so a branch's migration can add an enum
// value before the code that understands it ships. Validating against the enum
// let a caller set a plan with no label, no badge colour, and — since an
// unknown plan reads as CORE in `planClears` — no add-on capabilities either.
//
// LITE used to be excluded here, because a LITE tenant had no tenant database
// and this route provisions a Neon project. That is no longer true: LITE is a
// pared-down DEFAULT and gets its own database like every other plan (see the
// August 2026 decision in docs/lite-plan.md §3b). One provisioning path, one
// storage model, and no registry row whose plan and storage disagree.
const VALID_PLANS: string[] = Object.keys(assignablePlanLabels);
const VALID_STATUSES: string[] = [...tenantStatusEnum.enumValues];

// GET /api/admin/tenants - List all tenants
export async function GET() {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  return NextResponse.json(await listPlatformTenants());
}

// POST /api/admin/tenants - Create a new tenant (provisions its own database)
export async function POST(request: Request) {
  const result = await requireRole("PLATFORM_ADMIN");
  if ("response" in result) return result.response;

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  // Core + Portal: what the retired DEFAULT tier was, and the last default.
  const { name, slug, plan = "CORE_PORTAL_PRO", status = "ACTIVE", adminEmail } = body;

  if (!name?.trim() || !slug?.trim()) {
    return NextResponse.json(
      { error: "Name and slug are required." },
      { status: 400 }
    );
  }
  if (!VALID_PLANS.includes(plan)) {
    return NextResponse.json({ error: "Invalid plan." }, { status: 400 });
  }
  if (!VALID_STATUSES.includes(status)) {
    return NextResponse.json({ error: "Invalid status." }, { status: 400 });
  }
  if (
    adminEmail !== undefined &&
    String(adminEmail).trim() !== "" &&
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(adminEmail).trim())
  ) {
    return NextResponse.json({ error: "Invalid admin email." }, { status: 400 });
  }

  const normalizedSlug = String(slug)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "");

  if (normalizedSlug.length < 2) {
    return NextResponse.json(
      { error: "Slug must be at least 2 characters (letters, numbers, hyphens)." },
      { status: 400 }
    );
  }
  // Provisioning enforces this too (it is what protects the CREATE DATABASE
  // identifier from silent truncation); checking here turns that throw into a
  // 400 the admin can act on instead of a 500 mid-provision.
  if (normalizedSlug.length > MAX_TENANT_SLUG_LENGTH) {
    return NextResponse.json(
      { error: `Slug must be ${MAX_TENANT_SLUG_LENGTH} characters or fewer.` },
      { status: 400 }
    );
  }

  // Districts always get their own Neon project — never fall back to
  // co-locating a tenant database on the control DB's own Postgres server —
  // except in single-project mode, which exists to do exactly that for one
  // district (src/lib/db/single-project.ts; createTenant enforces the one).
  if (!neonApiConfigured() && !singleNeonProjectMode()) {
    return NextResponse.json(
      {
        error:
          "NEON_API_KEY is not set. Districts must be provisioned as their own Neon " +
          "project — set NEON_API_KEY and NEON_ORG_ID (a native Neon org) before creating a district.",
      },
      { status: 500 }
    );
  }

  const controlDb = getControlDb();

  // Check slug uniqueness
  const existing = await controlDb.query.tenants.findFirst({
    where: (t, { eq }) => eq(t.slug, normalizedSlug),
  });

  if (existing) {
    return NextResponse.json(
      { error: `Slug "${normalizedSlug}" is already taken.` },
      { status: 409 }
    );
  }

  const created = await createTenant({
    name: String(name).trim(),
    slug: normalizedSlug,
    plan: plan as Plan,
    status: status as (typeof tenantStatusEnum.enumValues)[number],
    adminEmail: typeof adminEmail === "string" ? adminEmail : null,
    // A district created here hasn't said whether it wants Drive at all —
    // exampleblob and cedar73 both ended up with a permanently unused
    // service account (and, once federation exists, an unused IAM grant)
    // from this defaulting to true. Minting happens on demand instead: the
    // "Create service account" button in the district's own Drive panel
    // (POST .../drive-service-account/provision) already does exactly this,
    // for the moment a district actually decides to connect a Drive.
    provisionServiceAccount: false,
  });

  if (!created.ok) {
    console.error("[/api/admin/tenants] district creation failed:", created.error);
    return NextResponse.json({ error: created.error }, { status: 500 });
  }

  // Mirror GET's column allowlist — never return the encrypted connection string.
  const { connectionStringEncrypted: _, ...safeTenant } = created.tenant;
  return NextResponse.json({ data: safeTenant }, { status: 201 });
}
