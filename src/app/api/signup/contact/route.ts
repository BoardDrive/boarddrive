/**
 * POST /api/signup/contact — a way through for a district the email gate
 * refused.
 *
 * The org-email check (src/lib/signup/org-email.ts) is deliberately
 * fail-closed, which means it will sometimes refuse a real district on mail
 * infrastructure it does not recognise. Without this route that district
 * simply leaves, and nobody ever learns the gate was too tight. With it, the
 * refusal costs one form, and every submission is evidence about which
 * providers the allowlist is missing.
 *
 * This route cannot provision anything. It sends a message to the operator,
 * who creates the district by hand from /platform/tenants if it checks out.
 * That is the whole point of routing a refusal through a human rather than
 * adding an escape hatch to the gate itself.
 */
import { NextRequest, NextResponse } from "next/server";
import { isMultiTenant } from "@/lib/deployment";
import { getPlatformSetting } from "@/lib/settings";
import { getEmailConfig, sendEmail } from "@/lib/email/send";
import { platformAdminEmail } from "@/lib/platform-admin";
import { SIGNUP_COOKIE, decodeSignupIdentity } from "@/lib/signup/identity";
import { classifyOrgEmail } from "@/lib/signup/org-email";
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
  if (signupRateLimited(`${identity.domain}:contact`, { windowMs: 60 * 60_000, max: 2 })) {
    return NextResponse.json(
      { error: "We already have your request. We'll be in touch." },
      { status: 429 }
    );
  }

  // Only for addresses the gate actually refused. A district that could just
  // press Start Free should press Start Free.
  const org = await classifyOrgEmail(identity.domain, identity.hd);
  if (org.allowed) {
    return NextResponse.json(
      { error: "Your address works — go ahead and start your trial." },
      { status: 400 }
    );
  }

  const body = await request.json().catch(() => null);
  const districtName =
    typeof body?.districtName === "string" ? body.districtName.trim().slice(0, 255) : "";
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 2000) : "";

  const emailConfig = await getEmailConfig();
  const to = (await getPlatformSetting("signupContactEmail")) || platformAdminEmail();

  if (!emailConfig || !to) {
    // Log it even when we cannot mail it — a request that reached this route is
    // worth knowing about, and the page tells them how to reach us directly.
    console.error(
      `[/api/signup/contact] cannot send (email unconfigured); request from a sender at ${identity.email.split("@").pop()} ` +
        `for "${districtName}" refused as ${org.reason}`
    );
    return NextResponse.json({ sent: false, reason: "email-unconfigured" });
  }

  try {
    await sendEmail({
      to,
      replyTo: identity.email,
      subject: `Trial request: ${districtName || identity.domain}`,
      html:
        `<p><strong>${escapeHtml(identity.name ?? identity.email)}</strong> ` +
        `(${escapeHtml(identity.email)}) asked to start a trial.</p>` +
        `<ul>` +
        `<li>Organization: ${escapeHtml(districtName || "not given")}</li>` +
        `<li>Domain: ${escapeHtml(identity.domain)}</li>` +
        `<li>Refused because: ${escapeHtml(org.reason)}</li>` +
        `</ul>` +
        (note ? `<p>${escapeHtml(note)}</p>` : ""),
    }, emailConfig);
  } catch (err) {
    console.error("[/api/signup/contact] failed to send:", err);
    return NextResponse.json({ sent: false, reason: "send-failed" });
  }

  return NextResponse.json({ sent: true });
}
