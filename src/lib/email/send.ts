/**
 * The one place outgoing email is sent from.
 *
 * Every sender — sign-in links (self-service and admin), minutes delivery, the
 * signup notices — goes through `sendEmail()`, and the platform setting
 * `emailProvider` picks the backend:
 *
 *   resend      — the Resend SDK with `resendApiKey` (the default while blank)
 *   cloudflare  — Cloudflare Email Service with `cloudflareAccountId` +
 *                 `cloudflareEmailApiToken` (src/lib/email/cloudflare.ts)
 *   smtp        — the district's own mail server or relay (Google Workspace's
 *                 smtp-relay.gmail.com, for one): `smtpHost`, `smtpPort`,
 *                 `smtpSecurity`, and optionally `smtpUser` + `smtpPassword`
 *                 (src/lib/email/smtp.ts). For self-hosted installs, where a
 *                 new vendor account is the setup step to avoid.
 *
 * The switch is a setting, not a deploy, so moving providers — or moving back
 * — is a save on /platform/settings. `emailFrom` is shared: the same verified
 * sender has to be onboarded with whichever provider is selected.
 *
 * Deliberately under src/lib, not src/ee: the signup notices run on public,
 * ungated routes for FREE districts (the src/lib/privacy argument).
 */
import { Resend } from "resend";
import { getPlatformSettings } from "@/lib/settings";
import {
  sendViaCloudflare,
  CloudflareEmailError,
  CLOUDFLARE_RECIPIENT_SUPPRESSED,
} from "./cloudflare";
import { sendViaSmtp, defaultSecurityForPort, type SmtpConfig, type SmtpSecurity } from "./smtp";
import { withResendDefaultFrom } from "./resend-sender";

/** Every platform setting the email path reads, for one batched lookup. */
export const EMAIL_SETTING_KEYS = [
  "emailProvider",
  "emailFrom",
  "resendApiKey",
  "cloudflareAccountId",
  "cloudflareEmailApiToken",
  "smtpHost",
  "smtpPort",
  "smtpSecurity",
  "smtpUser",
  "smtpPassword",
] as const;

type EmailConfig =
  | { provider: "resend"; from: string; apiKey: string }
  | { provider: "cloudflare"; from: string; accountId: string; apiToken: string }
  | ({ provider: "smtp"; from: string } & SmtpConfig);

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  /** Inferred from the extension when omitted. */
  contentType?: string;
}

export interface OutgoingEmail {
  to: string | string[];
  subject: string;
  text?: string;
  html?: string;
  replyTo?: string;
  /**
   * Extra headers, e.g. `Auto-Submitted: auto-replied` on a machine answer so
   * the receiving side does not answer it back. Cloudflare accepts only an
   * allowlist plus `X-…` names and refuses the whole send on any other, so
   * keep to headers RFC 3834 / 5322 define.
   */
  headers?: Record<string, string>;
  attachments?: EmailAttachment[];
}

function present(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Settings → a usable config, or null when the selected provider is missing a
 * credential or the sender. Pure, so callers that already batch-read settings
 * (the Auth.js factory) can use it without a second round trip.
 *
 * An unrecognised `emailProvider` resolves to null rather than falling back to
 * Resend: a typo must not quietly route mail through the vendor being retired.
 */
export function resolveEmailConfig(
  settings: Partial<Record<string, string | null | undefined>>
): EmailConfig | null {
  const from = present(settings.emailFrom);
  if (!from) return null;
  const provider = (present(settings.emailProvider) ?? "resend").toLowerCase();

  if (provider === "resend") {
    const apiKey = present(settings.resendApiKey);
    return apiKey ? { provider, from, apiKey } : null;
  }
  if (provider === "cloudflare") {
    const accountId = present(settings.cloudflareAccountId);
    const apiToken = present(settings.cloudflareEmailApiToken);
    return accountId && apiToken ? { provider, from, accountId, apiToken } : null;
  }
  if (provider === "smtp") {
    const host = present(settings.smtpHost);
    if (!host) return null;
    const portText = present(settings.smtpPort) ?? "587";
    const port = /^\d+$/.test(portText) ? Number(portText) : NaN;
    if (!(port >= 1 && port <= 65535)) return null;
    const securityText = (present(settings.smtpSecurity) ?? defaultSecurityForPort(port)).toLowerCase();
    if (securityText !== "starttls" && securityText !== "tls") return null;
    const user = present(settings.smtpUser);
    const password = present(settings.smtpPassword);
    // A user without a password (or the reverse) is half-configured: the
    // server would refuse every send, so it reads as "not configured".
    if (Boolean(user) !== Boolean(password)) return null;
    return { provider, from, host, port, security: securityText as SmtpSecurity, user, password };
  }
  return null;
}

/**
 * What to tell the person who pressed Send when one recipient failed. Most
 * failures are worth another try and stay generic; a suppressed address is
 * not — every retry is refused the same way — so it says so and what to do.
 */
export function recipientFailureMessage(err: unknown): string {
  if (err instanceof CloudflareEmailError && err.codes.includes(CLOUDFLARE_RECIPIENT_SUPPRESSED)) {
    return (
      "This address is blocking our email: earlier mail to it bounced or was reported as spam. " +
      "Sending again won't reach it. Check the address, or remove it from the list."
    );
  }
  return "Could not send";
}

export async function getEmailConfig(): Promise<EmailConfig | null> {
  // A blank sender with Resend selected is read from Resend's verified domain.
  return resolveEmailConfig(await withResendDefaultFrom(await getPlatformSettings([...EMAIL_SETTING_KEYS])));
}

/**
 * Send one message. Throws when email is unconfigured or the provider refuses
 * it — callers that must not fail over a notification catch it themselves.
 * Pass `config` when it has already been resolved.
 */
export async function sendEmail(message: OutgoingEmail, config?: EmailConfig | null): Promise<void> {
  const cfg = config === undefined ? await getEmailConfig() : config;
  if (!cfg) {
    throw new Error(
      "Email is not configured (set the provider, its credentials and emailFrom on /platform/settings)"
    );
  }

  if (cfg.provider === "smtp") {
    await sendViaSmtp(cfg, cfg.from, message);
    return;
  }

  if (cfg.provider === "cloudflare") {
    await sendViaCloudflare(
      { accountId: cfg.accountId, apiToken: cfg.apiToken },
      cfg.from,
      message
    );
    return;
  }

  if (!message.html && !message.text) throw new Error("Email has neither an html nor a text body");
  const base = {
    from: cfg.from,
    to: message.to,
    subject: message.subject,
    ...(message.replyTo ? { replyTo: message.replyTo } : {}),
    ...(message.headers && Object.keys(message.headers).length ? { headers: message.headers } : {}),
    ...(message.attachments?.length
      ? { attachments: message.attachments.map((a) => ({ filename: a.filename, content: a.content })) }
      : {}),
  };
  // The SDK's type wants at least one of html/text as a required key, so the
  // two shapes are spelled out rather than spread.
  const result = await new Resend(cfg.apiKey).emails.send(
    message.html
      ? { ...base, html: message.html, ...(message.text ? { text: message.text } : {}) }
      : { ...base, text: message.text as string }
  );
  if (result.error) {
    throw new Error(`Resend error: ${result.error.message ?? JSON.stringify(result.error)}`);
  }
}
