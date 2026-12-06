/**
 * Tell the operator a district just signed itself up.
 *
 * Self-serve signup provisions a FREE district with nobody in the loop, so
 * without this the first the operator hears of a new customer is a row on
 * /platform/tenants they happened to look at. The recipient is the same
 * `signupContactEmail` that /api/signup/contact mails (falling back to
 * PLATFORM_ADMIN_EMAIL), so there is one "signup mail goes here" address.
 *
 * Never throws: the district already exists by the time this runs, and a
 * signup must not fail over a notification.
 */
import { getPlatformSetting } from "@/lib/settings";
import { getEmailConfig, sendEmail } from "@/lib/email/send";
import { platformAdminEmail } from "@/lib/platform-admin";
import { escapeHtml } from "@/lib/html-escape";

export interface NewSignup {
  districtName: string;
  slug: string;
  email: string;
  name: string | null;
  domain: string;
  pricingGroup: string | null;
  origin: string;
}

export async function notifyOperatorOfSignup(signup: NewSignup): Promise<void> {
  try {
    const [emailConfig, configured] = await Promise.all([
      getEmailConfig(),
      getPlatformSetting("signupContactEmail"),
    ]);
    const to = configured || platformAdminEmail();
    if (!emailConfig || !to) {
      console.error(
        `[/api/signup] new district "${signup.slug}" not mailed to operator (email unconfigured)`
      );
      return;
    }

    const who = signup.name ? `${signup.name} (${signup.email})` : signup.email;
    const url = new URL(`/${signup.slug}`, signup.origin).toString();

    await sendEmail({
      to,
      replyTo: signup.email,
      subject: `New free signup: ${signup.districtName}`,
      html:
        `<p><strong>${escapeHtml(who)}</strong> just created a free BoardDrive account.</p>` +
        `<ul>` +
        `<li>Organization: ${escapeHtml(signup.districtName)}</li>` +
        `<li>Address: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></li>` +
        `<li>Domain: ${escapeHtml(signup.domain)}</li>` +
        (signup.pricingGroup
          ? `<li>Pricing group: ${escapeHtml(signup.pricingGroup)}</li>`
          : "") +
        `</ul>`,
    }, emailConfig);
  } catch (err) {
    console.error("[/api/signup] failed to notify operator of new signup:", err);
  }
}
