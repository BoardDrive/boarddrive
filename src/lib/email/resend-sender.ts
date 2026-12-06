/**
 * A sender address for Resend when nobody typed one.
 *
 * A self-hosted install adds Resend from the Vercel Marketplace, which puts
 * RESEND_API_KEY on the project and nothing else. The sending domain is
 * verified in Resend, so the address can be read from there instead of being
 * a second setting: `BoardDrive <boarddrive@{verified domain}>`.
 *
 * Only when `emailFrom` is blank — a typed address always wins. Best effort:
 * a key that may only send (Resend's "sending access" keys cannot list
 * domains), no verified domain, or Resend being unreachable all leave the
 * sender unset, which reads as "email not configured", as before.
 *
 * Cached per instance and per key: the Auth.js factory resolves email config
 * on every `auth()` call, and must not wait on Resend each time.
 */

const RESEND_DOMAINS_URL = "https://api.resend.com/domains";
const FOUND_TTL_MS = 10 * 60_000;
const MISSING_TTL_MS = 2 * 60_000;
const LOOKUP_TIMEOUT_MS = 2_000;

export const DEFAULT_SENDER_LOCAL_PART = "boarddrive";
export const DEFAULT_SENDER_NAME = "BoardDrive";

interface ResendDomain {
  name?: string;
  status?: string;
  created_at?: string;
}

/** The sender for a Resend domain list: the oldest verified domain, or null. */
export function senderFromDomains(domains: ResendDomain[]): string | null {
  const verified = domains
    .filter((d) => d.status === "verified" && typeof d.name === "string" && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d.name))
    .sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
  const domain = verified[0]?.name?.toLowerCase();
  return domain ? `${DEFAULT_SENDER_NAME} <${DEFAULT_SENDER_LOCAL_PART}@${domain}>` : null;
}

const cache = new Map<string, { from: string | null; expiresAt: number }>();
const inflight = new Map<string, Promise<string | null>>();

export function clearResendSenderCache(): void {
  cache.clear();
  inflight.clear();
}

async function lookup(apiKey: string): Promise<string | null> {
  try {
    const res = await fetch(RESEND_DOMAINS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: ResendDomain[] };
    return senderFromDomains(body.data ?? []);
  } catch {
    return null;
  }
}

export async function resendDefaultFrom(apiKey: string): Promise<string | null> {
  const hit = cache.get(apiKey);
  if (hit && hit.expiresAt > Date.now()) return hit.from;
  let pending = inflight.get(apiKey);
  if (!pending) {
    pending = lookup(apiKey).then((from) => {
      cache.set(apiKey, { from, expiresAt: Date.now() + (from ? FOUND_TTL_MS : MISSING_TTL_MS) });
      inflight.delete(apiKey);
      return from;
    });
    inflight.set(apiKey, pending);
  }
  return pending;
}

/**
 * Email settings with `emailFrom` filled from Resend when it is blank and
 * Resend is the provider. Anything else comes back unchanged.
 */
export async function withResendDefaultFrom<T extends Partial<Record<string, string | null | undefined>>>(
  settings: T
): Promise<T> {
  if (settings.emailFrom?.trim()) return settings;
  const provider = (settings.emailProvider?.trim() || "resend").toLowerCase();
  const apiKey = settings.resendApiKey?.trim();
  if (provider !== "resend" || !apiKey) return settings;
  const from = await resendDefaultFrom(apiKey);
  return from ? { ...settings, emailFrom: from } : settings;
}
