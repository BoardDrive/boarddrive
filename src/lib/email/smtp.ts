/**
 * SMTP sending — for a district that already runs its own mail: Google
 * Workspace's SMTP relay (smtp-relay.gmail.com), a Microsoft 365 relay, or any
 * other server. Selected by `emailProvider = smtp` (src/lib/email/send.ts).
 *
 * TLS is required, never optional: `starttls` (port 587, the default) upgrades
 * the connection and refuses to continue if the server will not; `tls` (port
 * 465) is encrypted from the first byte. There is deliberately no plaintext
 * mode — the password, sign-in links and board material would cross the
 * network in the clear.
 *
 * Authentication is optional because Google's relay can admit by IP address
 * instead. That only works from a fixed address (a district's own server), not
 * from a serverless host, so most installs set a user and password (for Google:
 * a Workspace account with an app password).
 */
import nodemailer from "nodemailer";
import type { OutgoingEmail } from "./send";

export type SmtpSecurity = "starttls" | "tls";

export interface SmtpConfig {
  host: string;
  port: number;
  security: SmtpSecurity;
  /** Both or neither: a half-set pair resolves to "not configured". */
  user: string | null;
  password: string | null;
}

/** Bounded so a dead server fails the send instead of hanging the request. */
const CONNECTION_TIMEOUT_MS = 15_000;
const GREETING_TIMEOUT_MS = 10_000;
const SOCKET_TIMEOUT_MS = 30_000;

/** The default security for a port: 465 is implicit TLS, everything else STARTTLS. */
export function defaultSecurityForPort(port: number): SmtpSecurity {
  return port === 465 ? "tls" : "starttls";
}

function transportFor(config: SmtpConfig) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.security === "tls",
    // STARTTLS mode: refuse to send at all if the server does not upgrade.
    requireTLS: config.security === "starttls",
    // Certificates are always verified; there is no switch to turn that off.
    tls: { rejectUnauthorized: true, servername: config.host },
    ...(config.user && config.password
      ? { auth: { user: config.user, pass: config.password } }
      : {}),
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
}

/**
 * The server's own words without anything that could carry the password.
 * nodemailer's errors hold the SMTP response ("535 5.7.8 Username and
 * Password not accepted"), which is what an administrator needs to see.
 */
export function describeSmtpError(err: unknown): string {
  if (err && typeof err === "object") {
    const e = err as { code?: string; responseCode?: number; response?: string; message?: string };
    const parts = [e.code, e.responseCode ? String(e.responseCode) : null, e.response ?? e.message]
      .filter(Boolean)
      .map(String);
    if (parts.length) return parts.join(" ").slice(0, 300);
  }
  return String(err).slice(0, 300);
}

export async function sendViaSmtp(config: SmtpConfig, from: string, message: OutgoingEmail): Promise<void> {
  if (!message.html && !message.text) throw new Error("Email has neither an html nor a text body");
  const transport = transportFor(config);
  try {
    await transport.sendMail({
      from,
      to: message.to,
      subject: message.subject,
      ...(message.text ? { text: message.text } : {}),
      ...(message.html ? { html: message.html } : {}),
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      ...(message.headers && Object.keys(message.headers).length ? { headers: message.headers } : {}),
      ...(message.attachments?.length
        ? {
            attachments: message.attachments.map((a) => ({
              filename: a.filename,
              content: a.content,
              ...(a.contentType ? { contentType: a.contentType } : {}),
            })),
          }
        : {}),
    });
  } catch (err) {
    throw new Error(`SMTP error: ${describeSmtpError(err)}`);
  } finally {
    transport.close();
  }
}

/**
 * Connect, upgrade to TLS and log in, without sending anything — the
 * Services dashboard's live check. Resolves to the server's refusal on failure.
 */
export async function verifySmtp(config: SmtpConfig): Promise<{ ok: true } | { ok: false; detail: string }> {
  const transport = transportFor(config);
  try {
    await transport.verify();
    return { ok: true };
  } catch (err) {
    return { ok: false, detail: describeSmtpError(err) };
  } finally {
    transport.close();
  }
}
