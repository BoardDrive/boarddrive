/**
 * Admin-initiated magic link delivery.
 *
 * A SUPERUSER can trigger a one-time sign-in link for any user from the user
 * management page. We generate a verification token compatible with the
 * NextAuth email provider's callback handler — the same flow a user would
 * trigger themselves via /login — so clicking the link signs them in directly.
 *
 * Token format follows Auth.js v5: a random 32-byte hex token is sent to the
 * user, while a SHA-256 hash of `${token}${AUTH_SECRET}` is stored in the
 * verification_tokens table. The /api/auth/callback/resend route validates by
 * re-hashing and looking up the row.
 *
 * The admin may also send the same email WITHOUT a link (`includeLink: false`),
 * in which case the button points at the district's own login page and **no
 * token is minted at all** — a verification token nobody was sent is still a
 * live credential sitting in the table until it expires.
 */
import { createHash, randomBytes } from "crypto";
import { getTenantDb } from "@/lib/db/tenant-db";
import { verificationTokens } from "@/lib/db/schema";
import { getTenantSetting } from "@/lib/settings";
import { getEmailConfig, sendEmail } from "@/lib/email/send";
import {
  DEFAULT_MAGIC_LINK_LIFETIME_HOURS,
  MAGIC_LINK_LIFETIME_SETTING_KEY,
  magicLinkLifetimeLabel,
  magicLinkLifetimeMs,
  parseMagicLinkLifetimeHours,
} from "@/lib/magic-link-lifetime";
import { escapeHtml } from "@/lib/html-escape";

interface SendAdminMagicLinkArgs {
  email: string;
  userName?: string | null;
  districtName?: string | null;
  origin?: string | null;
  /** Tenant whose database stores the verification token. Optional: when
   *  omitted, the tenant is resolved from the current request context. */
  tenantId?: string;
  /** District slug from the tenant registry, used to build the district login
   *  URL when no sign-in link is minted. Falls back to `${authUrl}/login`. */
  tenantSlug?: string | null;
  /** Replaces the default subject outright when non-blank. */
  subject?: string | null;
  /** Plain-text note rendered between the greeting and the lead paragraph. */
  message?: string | null;
  /** Defaults to true — mint and send a one-time sign-in link. */
  includeLink?: boolean;
  /** Test helper: mangle the token in the emailed URL (the stored row is the
   *  real one), so the link is intentionally dead. */
  mangleToken?: boolean;
}

function hashToken(token: string, secret: string): string {
  return createHash("sha256").update(`${token}${secret}`).digest("hex");
}

interface MagicLinkPayload {
  identifier: string;
  /** null when the caller asked for no link — nothing was written to the
   *  verification_tokens table in that case. */
  link: string | null;
  /** The district's own login page — the button target when there is no link. */
  signInUrl: string;
  subject: string;
  text: string;
  html: string;
  message: string | null;
}

/**
 * Assemble the email. Subject, greeting and the optional admin message are
 * shared by both paths; only the link half is conditional, and the token is
 * minted inside that half so the no-link path can never leave one behind.
 */
async function buildMagicLink(args: SendAdminMagicLinkArgs): Promise<MagicLinkPayload> {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not configured");
  const authUrl = process.env.AUTH_URL ?? args.origin?.trim();
  if (!authUrl) throw new Error("AUTH_URL is not configured");
  const base = authUrl.replace(/\/$/, "");

  const identifier = args.email.toLowerCase().trim();
  const includeLink = args.includeLink !== false;

  const slug = args.tenantSlug?.trim();

  // How long the token is good for is a per-district setting (24/48/72), and
  // the same value drives the "expires in N hours" line below — the copy can
  // never promise a window the row doesn't have.
  // Settings are read per-tenant, so the id has to be explicit — both routes
  // pass it. Deliberately NOT resolved from ambient request context here: that
  // costs a control-DB round trip on every send, and this file is EE code that
  // should take its tenant from the caller. With no id we fall through to the
  // 24-hour default rather than guessing longer.
  const lifetimeHours = args.tenantId
    ? parseMagicLinkLifetimeHours(
        await getTenantSetting(MAGIC_LINK_LIFETIME_SETTING_KEY, args.tenantId)
      )
    : DEFAULT_MAGIC_LINK_LIFETIME_HOURS;

  let link: string | null = null;
  if (includeLink) {
    const token = randomBytes(32).toString("hex");
    const hashed = hashToken(token, secret);
    const expires = new Date(Date.now() + magicLinkLifetimeMs(lifetimeHours));

    const db = await getTenantDb(args.tenantId);
    await db.insert(verificationTokens).values({ identifier, token: hashed, expires });

    // Where the member is sent depends on whether we know their district.
    //
    // With a slug: /{slug}/auth/link, a page of our own (src/app/auth/link).
    // The proxy resolves the slug there and sets bd-login-tenant BEFORE the
    // token is judged, so an expired one still lands on this district's login
    // page. That page then forwards to the unslugged callback.
    //
    // The slug must NOT go in front of /api/auth itself. The proxy would
    // rewrite it happily, but Auth.js parses the ORIGINAL pathname to find its
    // action, fails to strip its /api/auth basePath, and answers 400 — every
    // link minted that way is dead on arrival. That shipped once; see c7d3c2d.
    //
    // Without a slug we go straight to the callback, exactly as before. A
    // single-tenant deployment resolves its tenant from DEFAULT_TENANT_SLUG
    // and never needed the hop.
    if (slug) {
      const bounce = new URL(`${base}/${slug}/auth/link`);
      bounce.searchParams.set("token", args.mangleToken ? token.slice(1) + "0" : token);
      bounce.searchParams.set("email", identifier);
      link = bounce.toString();
    } else {
      const callback = new URL(`${base}/api/auth/callback/resend`);
      callback.searchParams.set("token", args.mangleToken ? token.slice(1) + "0" : token);
      callback.searchParams.set("email", identifier);
      callback.searchParams.set("callbackUrl", `${base}/auth/redirect`);
      link = callback.toString();
    }
  }

  const signInUrl = slug ? `${base}/${slug}/login` : `${base}/login`;
  const cta = link ?? signInUrl;

  const district = args.districtName?.trim() || "BoardDrive";
  const greeting = args.userName?.trim() ? `Hi ${args.userName.trim()},` : "Hello,";
  const message = args.message?.trim() || null;
  const subject =
    args.subject?.trim() ||
    (link ? `Your sign-in link for ${district}` : `A message from ${district}`);

  const lead = link
    ? `An administrator has sent you a one-time sign-in link. Click below to sign in to ${district}:`
    : `You can sign in to ${district} any time:`;
  const leadHtml = link
    ? `An administrator has sent you a one-time sign-in link. Click below to sign in to <strong>${escapeHtml(district)}</strong>:`
    : `You can sign in to <strong>${escapeHtml(district)}</strong> any time:`;

  const text =
    `${greeting}\n\n` +
    (message ? `${message}\n\n` : "") +
    `${lead}\n\n` +
    `${cta}\n\n` +
    (link
      ? `This link expires in ${magicLinkLifetimeLabel(lifetimeHours)} and can only be used once.\n\n`
      : "") +
    `If you didn't expect this email, you can safely ignore it.\n\n` +
    `— ${district} via BoardDrive`;

  // Escape first, then turn newlines into markup — escaping afterwards would
  // turn the <br/> back into text. `white-space:pre-line` keeps the rest of the
  // admin's spacing intact for clients that honour it.
  const messageHtml = message
    ? `<p style="white-space:pre-line;">${escapeHtml(message).replace(/\n/g, "<br/>")}</p>\n    `
    : "";
  const linkHtml = link
    ? `<p style="color:#6b7280;font-size:14px;">Or copy and paste this URL into your browser:<br/><a href="${link}" style="color:#1e3a8a;word-break:break-all;">${escapeHtml(link)}</a></p>
    <p style="color:#6b7280;font-size:14px;">This link expires in ${magicLinkLifetimeLabel(lifetimeHours)} and can only be used once.</p>
    `
    : "";

  const html = `<!DOCTYPE html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;line-height:1.5;color:#1a1a1a;max-width:560px;margin:0 auto;padding:24px;">
    <p>${escapeHtml(greeting)}</p>
    ${messageHtml}<p>${leadHtml}</p>
    <p style="margin:24px 0;">
      <a href="${cta}" style="display:inline-block;background:#1e3a8a;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:500;">${link ? "Sign in" : "Go to sign-in"}</a>
    </p>
    ${linkHtml}<p style="color:#6b7280;font-size:14px;">If you didn't expect this email, you can safely ignore it.</p>
    <p style="color:#6b7280;font-size:14px;">— ${escapeHtml(district)} via BoardDrive</p>
  </body></html>`;

  return { identifier, link, signInUrl, subject, text, html, message };
}

/**
 * Generate the message without sending it.
 *
 * `link` is null when the caller passed `includeLink: false` — no token exists,
 * and `signInUrl` (the district's public login page) is what the admin has to
 * hand instead.
 */
export async function generateAdminMagicLink(args: SendAdminMagicLinkArgs): Promise<{
  link: string | null;
  signInUrl: string;
  subject: string;
  message: string | null;
}> {
  const { link, signInUrl, subject, message } = await buildMagicLink(args);
  return { link, signInUrl, subject, message };
}

export async function sendAdminMagicLink(args: SendAdminMagicLinkArgs): Promise<void> {
  // Resolved before the token is minted, so an unconfigured deployment never
  // leaves a live credential in the table for a mail that was never sent.
  const config = await getEmailConfig();
  if (!config) {
    throw new Error("Email is not configured (set the provider, its credentials and emailFrom on /platform/settings)");
  }

  const { identifier, subject, text, html, link } = await buildMagicLink(args);

  console.log(
    `[admin-magic-link] Sending ${link ? "sign-in link" : "message (no link)"} to ${identifier}`
  );
  await sendEmail({ to: identifier, subject, text, html }, config);
}
