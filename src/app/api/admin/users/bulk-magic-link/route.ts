import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { and, inArray, ne } from "drizzle-orm";
import { PLATFORM_ADMIN_USER_ID } from "@/lib/platform-admin";
import { getTenantId, getTenantById } from "@/lib/tenant";
import { requireFeature } from "@/lib/features-server";
import { sendAdminMagicLink } from "@/ee";
import {
  MAGIC_LINK_ROSTER_ROLES,
  parseMagicLinkOptions,
  selectMagicLinkRecipients,
} from "@/lib/magic-link-options";
import { magicLinkOrigin } from "@/lib/magic-link-origin";

// Resend's rate limit is 2 req/s on most tiers. Sleep 550ms between sends to
// stay safely under that. A 10-person board roster takes ~5s total. Kept as-is
// for Cloudflare Email Service until its per-account limit is confirmed; the
// delay costs seconds on a board-sized roster either way.
const SEND_DELAY_MS = 550;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Bumped from the default 10s — at 10 board members × 550ms throttle + send
// time, we need headroom beyond the Hobby-plan default.
export const maxDuration = 60;

export async function POST(request: Request) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const gate = await requireFeature("magicLinkInvitesEnabled");
  if (gate) return gate;

  const body = await request.json().catch(() => ({}));

  const parsed = parseMagicLinkOptions(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const { subject, message, includeLink } = parsed.options;

  const db = await getTenantDb();

  // District name comes from the tenant registry (control DB) now that there
  // is no tenants table in the tenant database.
  const tenantId = await getTenantId();
  const tenant = tenantId ? await getTenantById(tenantId) : null;
  const districtName = tenant?.name ?? null;

  const eligible = await db
    .select({
      userId: users.id,
      email: users.email,
      name: users.name,
    })
    .from(users)
    // The platform-admin shadow row carries role SUPERUSER, so it matches this
    // filter — exclude it explicitly rather than mailing a sign-in link to the
    // sentinel address. Each link still goes only to the member's own inbox,
    // never back to the caller, which is why this route needs no role ceiling.
    .where(
      and(
        inArray(users.role, [...MAGIC_LINK_ROSTER_ROLES]),
        ne(users.id, PLATFORM_ADMIN_USER_ID)
      )
    );

  // A checkbox is not authorization: the client's list only ever narrows the
  // role query above, and an id that doesn't survive that intersection is
  // dropped without comment.
  const selection = selectMagicLinkRecipients(eligible, (body as { userIds?: unknown })?.userIds);
  if (!selection.ok) {
    return NextResponse.json({ error: selection.error }, { status: 400 });
  }
  const members = selection.recipients;

  const origin = magicLinkOrigin(request, "email");
  const sent: string[] = [];
  // `userId` lets a caller offer the fallback that actually helps whoever
  // could not be emailed — Login Help turns it into a QR code for them.
  const failed: { userId: string; name: string; email: string; error: string }[] = [];

  for (let i = 0; i < members.length; i++) {
    const member = members[i];
    if (!member.email) {
      failed.push({ userId: member.userId, name: member.name, email: "", error: "No email on file" });
      continue;
    }
    try {
      await sendAdminMagicLink({
        email: member.email,
        userName: member.name,
        districtName,
        tenantSlug: tenant?.slug ?? null,
        // Explicit so the lifetime setting is read from this district even if the
        // signed tenant header is ever absent on this path.
        tenantId: tenantId ?? undefined,
        origin,
        subject,
        message,
        includeLink,
      });
      sent.push(member.email);
    } catch (err) {
      const failure = err instanceof Error ? err.message : "Unknown error";
      console.error(`[/api/admin/users/bulk-magic-link] failed for user ${member.userId}:`, err);
      failed.push({ userId: member.userId, name: member.name, email: member.email, error: failure });
    }
    // Throttle to stay under the provider's rate limit. Skip after the last send.
    if (i < members.length - 1) {
      await sleep(SEND_DELAY_MS);
    }
  }

  return NextResponse.json({ sent: sent.length, failed });
}
