/**
 * The self-service sign-in email (the "Email me a sign-in link" button).
 *
 * Auth.js's email provider normally sends this itself, straight to Resend. We
 * override its `sendVerificationRequest` so it goes through `sendEmail()` like
 * everything else; this is the same message Auth.js's default template sent,
 * so switching the send path does not change what members receive.
 * Admin-sent links have their own copy in src/ee/auth/send-magic-link.ts.
 */
import type { OutgoingEmail } from "./send";

export function signInLinkEmail(to: string, url: string, brandColor?: string): OutgoingEmail {
  const { host } = new URL(url);
  // An invisible space after each dot stops Outlook and Apple Mail linkifying
  // the host, which reads as though it were the thing to click.
  const escapedHost = host.replace(/\./g, "&#8203;.");
  const color = brandColor || "#346df1";

  const html = `
<body style="background: #f9f9f9;">
  <table width="100%" border="0" cellspacing="20" cellpadding="0"
    style="background: #fff; max-width: 600px; margin: auto; border-radius: 10px;">
    <tr>
      <td align="center"
        style="padding: 10px 0px; font-size: 22px; font-family: Helvetica, Arial, sans-serif; color: #444;">
        Sign in to <strong>${escapedHost}</strong>
      </td>
    </tr>
    <tr>
      <td align="center" style="padding: 20px 0;">
        <table border="0" cellspacing="0" cellpadding="0">
          <tr>
            <td align="center" style="border-radius: 5px;" bgcolor="${color}"><a href="${url}"
                target="_blank"
                style="font-size: 18px; font-family: Helvetica, Arial, sans-serif; color: #fff; text-decoration: none; border-radius: 5px; padding: 10px 20px; border: 1px solid ${color}; display: inline-block; font-weight: bold;">Sign
                in</a></td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td align="center"
        style="padding: 0px 0px 10px 0px; font-size: 16px; line-height: 22px; font-family: Helvetica, Arial, sans-serif; color: #444;">
        If you did not request this email you can safely ignore it.
      </td>
    </tr>
  </table>
</body>
`;

  return {
    to,
    subject: `Sign in to ${host}`,
    html,
    text: `Sign in to ${host}\n${url}\n\n`,
  };
}
