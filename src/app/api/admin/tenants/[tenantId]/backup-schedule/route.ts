import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getControlDb } from "@/lib/db/control";
import { tenants } from "@/lib/db/control-schema";
import { eq } from "drizzle-orm";
import {
  getBackupSchedule,
  getDefaultBranchId,
  neonApiConfigured,
  setBackupSchedule,
} from "@/lib/neon/api";

/**
 * A district's Neon snapshot schedule.
 *
 * Provisioning applies it (see configureTenantBackups) but never fails over it,
 * so this is where a platform admin sees what actually took and re-applies it —
 * the same retry shape as .../migrate. It is also how a district provisioned
 * before automatic backups existed gets one.
 */

async function resolveProject(tenantId: string) {
  const tenant = await getControlDb().query.tenants.findFirst({
    where: eq(tenants.id, tenantId),
  });
  if (!tenant) {
    return { response: NextResponse.json({ error: "Tenant not found." }, { status: 404 }) };
  }
  if (!tenant.neonProjectId) {
    return {
      response: NextResponse.json(
        { error: "This district's database is not a Neon project — nothing to schedule." },
        { status: 400 }
      ),
    };
  }
  if (!neonApiConfigured()) {
    return {
      response: NextResponse.json(
        { error: "NEON_API_KEY is not set — cannot read or change backup schedules." },
        { status: 500 }
      ),
    };
  }
  return { projectId: tenant.neonProjectId };
}

// GET /api/admin/tenants/[tenantId]/backup-schedule - current snapshot schedule
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const auth = await requireRole("PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  const { tenantId } = await params;
  const project = await resolveProject(tenantId);
  if ("response" in project) return project.response;

  try {
    const branchId = await getDefaultBranchId(project.projectId);
    if (!branchId) {
      console.error(`[/api/admin/tenants/[tenantId]/backup-schedule] no default branch for project ${project.projectId}`);
      return NextResponse.json({ error: "No default branch found." }, { status: 502 });
    }
    return NextResponse.json({ branchId, schedule: await getBackupSchedule(project.projectId, branchId) });
  } catch (err) {
    console.error("[/api/admin/tenants/[tenantId]/backup-schedule] read failed:", err);
    return NextResponse.json({ error: "Could not read the backup schedule from Neon." }, { status: 502 });
  }
}

// POST /api/admin/tenants/[tenantId]/backup-schedule - (re-)apply the default schedule
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ tenantId: string }> }
) {
  const auth = await requireRole("PLATFORM_ADMIN");
  if ("response" in auth) return auth.response;

  const { tenantId } = await params;
  const project = await resolveProject(tenantId);
  if ("response" in project) return project.response;

  try {
    const branchId = await getDefaultBranchId(project.projectId);
    if (!branchId) {
      console.error(`[/api/admin/tenants/[tenantId]/backup-schedule] no default branch for project ${project.projectId}`);
      return NextResponse.json({ error: "No default branch found." }, { status: 502 });
    }
    await setBackupSchedule(project.projectId, branchId);
    return NextResponse.json({
      status: "success",
      branchId,
      schedule: await getBackupSchedule(project.projectId, branchId),
    });
  } catch (err) {
    console.error("[/api/admin/tenants/[tenantId]/backup-schedule] write failed:", err);
    // Scheduled snapshots are a Neon beta and are a paid-plan feature, so a
    // refusal here is usually the org's plan rather than anything about this
    // district — say so instead of returning a bare 500.
    return NextResponse.json(
      {
        error:
          "Neon refused the backup schedule. Scheduled snapshots are a beta feature " +
          "on paid Neon plans — check the plan on the org NEON_ORG_ID points at.",
      },
      { status: 502 }
    );
  }
}
