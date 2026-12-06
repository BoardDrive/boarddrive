import { NextResponse } from "next/server";
import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getTenantId, getTenantById } from "@/lib/tenant";
import { requireFeature } from "@/lib/features-server";
import { sendAdminMagicLink, generateAdminMagicLink } from "@/ee";
import { isPlatformAdminShadowId } from "@/lib/platform-admin";
import { canSendMagicLink, type MagicLinkDelivery } from "@/lib/permissions";
import { parseMagicLinkOptions } from "@/lib/magic-link-options";
import { magicLinkOrigin } from "@/lib/magic-link-origin";
import type { Role } from "@/lib/types";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ userId: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const gate = await requireFeature("magicLinkInvitesEnabled");
  if (gate) return gate;

  const { userId } = await params;

  const body = await request.json().catch(() => ({}));
  const requestedEmail =
    typeof body?.email === "string" ? body.email.toLowerCase().trim() : null;
  const action: "send" | "generate" = body?.action === "generate" ? "generate" : "send";

  const parsed = parseMagicLinkOptions(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const { subject, message, includeLink } = parsed.options;

  // The platform admin's shadow row is an FK anchor, not a sign-in identity —
  // the same exclusion the user routes apply. Its id is a fixed constant, so
  // without this it is guessable.
  if (isPlatformAdminShadowId(userId)) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const db = await getTenantDb();
  const row = await db.query.users.findFirst({
    where: eq(users.id, userId),
    columns: { email: true, secondaryEmail: true, name: true, role: true },
  });

  if (!row) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (!row.email) {
    return NextResponse.json({ error: "User has no email on file" }, { status: 400 });
  }

  // The ceiling is on WHERE THE LINK GOES, not on who the target is — see
  // `canSendMagicLink`, which the users page shares so the button and the API
  // cannot disagree. Emailing a peer superuser a link is allowed (it reaches
  // their inbox, not the caller's); copying one is not.
  const targetRole = (row.role as Role | null) ?? "PUBLIC";
  const callerIsPlatformAdmin = result.user.role === "PLATFORM_ADMIN";

  // Copying with `includeLink: false` mints nothing — what comes back is the
  // admin's own message plus the public login URL — so it is not the copy the
  // ceiling exists for.
  const delivery: MagicLinkDelivery =
    action === "generate" ? (includeLink ? "copy" : "copy-no-link") : "email";

  if (!canSendMagicLink(result.user.role, targetRole, delivery)) {
    return NextResponse.json(
      {
        error:
          delivery === "copy" && targetRole === "SUPERUSER"
            ? "Only a platform admin can copy a sign-in link for another superuser. " +
              "Send it to their email instead."
            : "Cannot create a sign-in link for a user with equal or higher privileges",
      },
      { status: 403 }
    );
  }

  // District name comes from the tenant registry (control DB) now that there
  // is no tenants table in the tenant database.
  const tenantId = await getTenantId();
  const tenant = tenantId ? await getTenantById(tenantId) : null;
  const districtName = tenant?.name ?? null;

  // Default to primary email; if caller specified one, it must match an
  // address on file so an admin can't send a sign-in link to an arbitrary
  // inbox. This is what makes `send` safe without a role ceiling above: the
  // link can only ever reach the target's own addresses.
  let targetEmail = row.email;
  if (requestedEmail) {
    const allowed = [row.email, row.secondaryEmail]
      .filter((e): e is string => !!e)
      .map((e) => e.toLowerCase());
    if (!allowed.includes(requestedEmail)) {
      return NextResponse.json(
        { error: "Email does not belong to this user" },
        { status: 400 }
      );
    }
    targetEmail = requestedEmail;
  }

  const linkArgs = {
    email: targetEmail,
    userName: row.name,
    districtName,
    tenantSlug: tenant?.slug ?? null,
    // Explicit so the lifetime setting is read from this district even if the
    // signed tenant header is ever absent on this path.
    tenantId: tenantId ?? undefined,
    origin: magicLinkOrigin(request, action === "generate" ? "display" : "email"),
    subject,
    message,
    includeLink,
  };

  if (action === "generate") {
    try {
      const payload = generateAdminMagicLink ? await generateAdminMagicLink(linkArgs) : null;
      if (!payload) return NextResponse.json({ error: "Feature not available" }, { status: 403 });
      if (payload.link) {
        // Handing the raw link back means an admin can sign in as this user
        // without the user ever seeing an email. Leave a trace of who minted it.
        console.warn(
          `[admin-magic-link] sign-in link generated by ${result.user.id} (${result.user.email}) ` +
            `for user ${userId} <${targetEmail}> role=${targetRole}`
        );
      }
      return NextResponse.json({
        success: true,
        email: targetEmail,
        link: payload.link,
        signInUrl: payload.signInUrl,
        subject: payload.subject,
        message: payload.message,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to generate magic link";
      console.error("[admin-magic-link] generate failed", err);
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  if (targetRole === "SUPERUSER" && !callerIsPlatformAdmin && includeLink) {
    // Peer-to-peer sends are permitted (the link goes to their inbox, not the
    // caller's), but they are worth a line: this is the one send that hands a
    // session to someone holding the same authority as the sender.
    console.info(
      `[admin-magic-link] sign-in link sent by ${result.user.id} (${result.user.email}) ` +
        `to peer superuser ${userId} <${targetEmail}>`
    );
  }

  try {
    await sendAdminMagicLink(linkArgs);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to send magic link";
    console.error("[admin-magic-link] send failed", err);
    return NextResponse.json({ error: message }, { status: 500 });
  }

  return NextResponse.json({ success: true, email: targetEmail });
}
