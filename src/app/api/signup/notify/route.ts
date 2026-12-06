/**
 * POST /api/signup/notify — ask the district that already has an account to
 * invite the person who just tried to sign up.
 *
 * Without this, "your district already has an account" is a dead end for the
 * one person the product most wants: a secretary whose superintendent started
 * a trial and forgot about it. The mail goes only to that district's own
 * SUPERUSERs, and only about someone who has just proved — via Google — that
 * they hold an address at the same domain.
 *
 * Deliberately not an invitation: this route cannot create a user, change a
 * role, or grant access. It sends a message and stops. Membership stays the
 * district's decision.
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { isMultiTenant } from "@/lib/deployment";
import { getTenantDb } from "@/lib/db/tenant-db";
import { users } from "@/lib/db/schema";
import { getEmailConfig, sendEmail } from "@/lib/email/send";
import { PLATFORM_ADMIN_SHADOW_EMAIL } from "@/lib/platform-admin";
import { SIGNUP_COOKIE, decodeSignupIdentity } from "@/lib/signup/identity";
import { findDomainClaim } from "@/lib/signup/domain";
import { signupRateLimited } from "@/lib/signup/rate-limit";
import { escapeHtml } from "@/lib/html-escape";

export async function POST(request: NextRequest) {
  if (!isMultiTenant()) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const identity = decodeSignupIdentity(request.cookies.get(SIGNUP_COOKIE)?.value);
  if (!identity) {
    return NextResponse.json({ error: "Sign in with Google to continue." }, { status: 401 });
  }
  // One notification per domain per window, not per IP: the point is to stop
  // the same district's owners being mailed repeatedly.
  if (signupRateLimited(`${identity.domain}:notify`, { windowMs: 60 * 60_000, max: 2 })) {
    return NextResponse.json(
      { error: "We've already passed your request along. Give them a little time." },
      { status: 429 }
    );
  }

  const claim = await findDomainClaim(identity.domain);
  if (!claim?.tenantId) {
    return NextResponse.json({ error: "No organization to notify." }, { status: 404 });
  }

  const emailConfig = await getEmailConfig();
  if (!emailConfig) {
    // Not an error the visitor can do anything about — the page falls back to
    // telling them to contact their administrator directly.
    return NextResponse.json({ sent: false, reason: "email-unconfigured" });
  }

  const db = await getTenantDb(claim.tenantId);
  const superusers = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.role, "SUPERUSER"));

  // The platform admin's shadow row lives in every district and is not a
  // person; mailing it would send district mail to the operator.
  const recipients = superusers
    .map((u) => u.email)
    .filter((email) => email && email !== PLATFORM_ADMIN_SHADOW_EMAIL);

  if (recipients.length === 0) {
    return NextResponse.json({ sent: false, reason: "no-recipients" });
  }

  const who = escapeHtml(identity.name ? `${identity.name} (${identity.email})` : identity.email);
  const org = escapeHtml(claim.tenantName ?? "your organization");

  try {
    await sendEmail({
      to: recipients,
      subject: `${identity.name ?? identity.email} would like access to BoardDrive`,
      html:
        `<p>${who} tried to start a BoardDrive trial for ${org}, ` +
        `but your organization already has an account.</p>` +
        `<p>If they should have access, add them from Settings &rarr; Users.</p>`,
    }, emailConfig);
  } catch (err) {
    console.error("[/api/signup/notify] failed to send:", err);
    return NextResponse.json({ sent: false, reason: "send-failed" });
  }

  return NextResponse.json({ sent: true });
}
