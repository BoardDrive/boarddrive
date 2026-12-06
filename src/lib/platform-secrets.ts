/**
 * Which platform settings are credentials, and how they cross the wire.
 *
 * These are WRITE-ONLY over HTTP: the form posts a new value, and reads get a
 * presence sentinel instead of the secret itself.
 *
 * The blast radius is what makes the friction worth it. `neonApiKey` is an
 * org-wide key that can delete any district's database; `googleServiceAccountKey`
 * is a private key that is a member of every district's Shared Drive. Returning
 * those on every settings-page load meant any XSS, shared-machine browser
 * cache, intercepting proxy, or HAR file attached to a support ticket leaked
 * the entire fleet's credentials — none of which requires the attacker to be a
 * platform admin themselves.
 */

export const SECRET_SETTING_KEYS: ReadonlySet<string> = new Set([
  "googleServiceAccountKey",
  "googleClientSecret",
  "neonApiKey",
  "aiApiKey",
  "aiGatewayApiKey",
  "resendApiKey",
  // Scoped to email sending, but it sends as the platform's verified domain —
  // leaked, it mails anyone a convincing sign-in link.
  "cloudflareEmailApiToken",
  // The district's own mail account (for Google, an app password): it can send
  // as that account to anyone, so it is never read back to the browser.
  "smtpPassword",
  "deepgramApiKey",
  "supadataApiKey",
  "workerSecret",
  "minutesWorkflowSecret",
  // Stripe: the secret key can move money and read every district's
  // billing history; the webhook secret is what makes an inbound event
  // trustworthy, so leaking it lets anyone forge a plan upgrade.
  "stripeSecretKey",
  "stripeWebhookSecret",
  // Phone briefings: the Twilio auth token places calls on the platform's
  // account and is what makes an inbound Twilio webhook trustworthy; the
  // bridge secret is what makes a request from the voice bridge trustworthy.
  "twilioAuthToken",
  "voiceBridgeSecret",
  // MCP connector: the secret that makes a request from services/mcp-server
  // trustworthy. It is not enough on its own (every call also carries a
  // user's own token), but leaked, it lets anyone probe tokens directly.
  "mcpServerSecret",
  // Email to Agenda: the key the inbound Email Worker signs deliveries with.
  // Anyone holding it can post a forged "received email" to every district's
  // intake endpoint (still only ever a draft item — see intake.ts — but it
  // spends that district's AI quota and sends the named user a reply).
  "agendaEmailWebhookSecret",
  // Help-video gift cards: orders gift cards against the platform's funding
  // source — leaked, it spends real money.
  "tremendousApiKey",
  // Platform review tool: reads the product's source. Read-only by scope, but
  // the repository is private and the code is the product.
  "reviewGithubToken",
]);

/**
 * Stands in for a stored secret on read.
 *
 * The settings form round-trips whatever GET returned, so an untouched secret
 * field posts this back — and the PUT handler skips it rather than overwriting
 * a live credential with the literal string. Rendered in a password input it
 * shows as dots, which reads correctly as "already configured". Clearing the
 * field to empty still clears the secret, which is the intended way to remove one.
 */
export const SECRET_SET_SENTINEL = "__SET__";

/** Replace secret values with the sentinel, leaving non-secret settings alone. */
export function redactSecretSettings(
  rows: { key: string; value: string }[]
): Record<string, string> {
  const data: Record<string, string> = {};
  for (const row of rows) {
    data[row.key] = SECRET_SETTING_KEYS.has(row.key)
      ? row.value
        ? SECRET_SET_SENTINEL
        : ""
      : row.value;
  }
  return data;
}
