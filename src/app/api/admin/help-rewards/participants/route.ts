import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { settings, users } from "@/lib/db/schema";
import { clearSettingsCache } from "@/lib/settings";
import { PLATFORM_ADMIN_USER_ID } from "@/lib/platform-admin";
import { getParticipants, getRewardConfig, slotHoldersThisYear } from "@/lib/help/rewards";
import { REWARD_PARTICIPANTS_SETTING_KEY } from "@/lib/help/reward-config";

// GET/PUT /api/admin/help-rewards/participants — which of this district's
// superusers may earn help-video gift cards (src/lib/help/rewards.ts).
//
// Its own route rather than PUT /api/settings, and deliberately absent from
// TENANT_WRITABLE_SETTING_KEYS: the list has rules the generic settings save
// cannot check (only superusers of this district, at most the platform's
// per-district limit, a slot held this year stays held).

async function candidates() {
  const db = await getTenantDb();
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(eq(users.role, "SUPERUSER"));
  return rows.filter((r) => r.id !== PLATFORM_ADMIN_USER_ID);
}

export async function GET() {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const tenantId = result.user.tenantId;
  if (!tenantId) return NextResponse.json({ error: "No tenant context" }, { status: 400 });

  const [cfg, participants, people, holders] = await Promise.all([
    getRewardConfig(),
    getParticipants(tenantId),
    candidates(),
    slotHoldersThisYear(tenantId),
  ]);
  return NextResponse.json({
    data: {
      enabled: cfg.enabled,
      max: cfg.maxPerDistrict,
      threshold: cfg.threshold,
      amountCents: cfg.amountCents,
      participants,
      // Earned a card this year: holds a slot until Jan 1 even if unticked.
      slotHolders: [...holders],
      candidates: people,
    },
  });
}

export async function PUT(req: NextRequest) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const tenantId = result.user.tenantId;
  if (!tenantId) return NextResponse.json({ error: "No tenant context" }, { status: 400 });

  const body = (await req.json().catch(() => ({}))) as { userIds?: unknown };
  if (!Array.isArray(body.userIds) || !body.userIds.every((x) => typeof x === "string")) {
    return NextResponse.json({ error: "userIds must be a list of user ids" }, { status: 400 });
  }
  const userIds = body.userIds as string[];
  if (new Set(userIds).size !== userIds.length) {
    return NextResponse.json({ error: "userIds has duplicates" }, { status: 400 });
  }

  const [cfg, people, holders, current] = await Promise.all([
    getRewardConfig(),
    candidates(),
    slotHoldersThisYear(tenantId),
    getParticipants(tenantId),
  ]);
  const allowed = new Set(people.map((p) => p.id));
  if (userIds.some((id) => !allowed.has(id))) {
    return NextResponse.json(
      { error: "Only this district's superusers can take part" },
      { status: 400 }
    );
  }
  // Slots this year = people listed now plus anyone who already earned a card
  // this year and was taken off; both count against the limit. Only an
  // addition is refused, so a district over a lowered limit can still remove.
  const used = new Set([...userIds, ...holders]);
  const adds = userIds.some((id) => !current.includes(id));
  if (adds && used.size > cfg.maxPerDistrict) {
    return NextResponse.json(
      {
        error: `Up to ${cfg.maxPerDistrict} people per district. Anyone who earned a card this year keeps their place until January 1.`,
      },
      { status: 400 }
    );
  }

  const db = await getTenantDb();
  const value = JSON.stringify(userIds);
  try {
    await db
      .insert(settings)
      .values({ key: REWARD_PARTICIPANTS_SETTING_KEY, value, updatedAt: new Date() })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
  } catch (err) {
    console.error("[/api/admin/help-rewards/participants] failed:", err);
    return NextResponse.json({ error: "Could not save" }, { status: 500 });
  }
  clearSettingsCache();
  return NextResponse.json({ data: { participants: userIds } });
}
