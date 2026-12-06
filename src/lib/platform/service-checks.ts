/**
 * Live/configured checks for the Services dashboard — one function per vendor
 * that has something checkable, returning a normalized result rather than
 * throwing. Every check is wrapped so a single vendor's outage or a network
 * blip shows up as that vendor's row, not a 500 for the whole dashboard (same
 * shape as the checks in /api/platform/federation-check).
 *
 * Deliberately reuses the modules the rest of the app already has for two of
 * these (Neon, AI Gateway) rather than re-deriving cost from scratch — see
 * src/lib/neon/usage-report.ts and src/lib/vercel/ai-gateway-report.ts.
 * Stripe is the same idea through the `@/ee` barrel: `checkStripeWebhook()`
 * lives in src/ee/billing/stripe.ts because it needs `requireStripe()`.
 */
import { getPlatformSetting, getPlatformSettings } from "@/lib/settings";
import { neonConsumptionConfigured } from "@/lib/neon/api";
import { fetchNeonUsageReport, NeonUsageError } from "@/lib/neon/usage-report";
import {
  reportingConfigured as gatewayReportingConfigured,
  fetchUsageReport,
  GatewayReportError,
} from "@/lib/vercel/ai-gateway-report";
import { hostedStorageReachable } from "@/lib/storage/providers/vercel-blob";
import { getCloudPlatformAuth } from "@/lib/google/credentials";
import { verifyCloudflareToken } from "@/lib/email/cloudflare";
import { EMAIL_SETTING_KEYS, resolveEmailConfig } from "@/lib/email/send";
import { senderFromDomains } from "@/lib/email/resend-sender";
import { verifySmtp } from "@/lib/email/smtp";
import { checkStripeWebhook } from "@/ee";

export type ServiceHealth = "ok" | "warning" | "error" | "unknown";

export interface ServiceCheckResult {
  health: ServiceHealth;
  detail: string;
  metric?: { label: string; value: string };
  /** Raw dollar figure behind `metric`, when there is one — lets the route compare against a budget. */
  costUsd?: number;
}

const CHECK_TIMEOUT_MS = 8_000;

function money(n: number): string {
  return `$${n.toFixed(2)}`;
}

async function checkNeon(): Promise<ServiceCheckResult> {
  if (!neonConsumptionConfigured()) {
    return { health: "unknown", detail: "NEON_API_KEY / NEON_ORG_ID not set — usage isn't tracked here." };
  }
  try {
    const report = await fetchNeonUsageReport(new Date(), 1);
    const period = report.periods[0];
    if (!period) return { health: "unknown", detail: "Neon returned no data for this month yet." };
    const totalCost = period.projects.reduce((sum, p) => sum + (p.totalCostUsd ?? 0), 0);
    const hasUnrated = period.projects.some((p) => p.totalCostUsd === null);
    return {
      health: "ok",
      detail: `${period.projects.length} tenant project(s) reporting${period.truncated ? " (partial — 60-day lookback limit)" : ""}.`,
      metric: { label: "This month", value: hasUnrated ? `${money(totalCost)}+ (some plans unrated)` : money(totalCost) },
      costUsd: totalCost,
    };
  } catch (err) {
    return {
      health: "error",
      detail: err instanceof NeonUsageError ? err.message : "Could not reach the Neon consumption API.",
    };
  }
}

async function checkAiGateway(): Promise<ServiceCheckResult> {
  if (!(await gatewayReportingConfigured())) {
    return { health: "unknown", detail: "AI_API_KEY not set — no gateway key configured." };
  }
  try {
    const report = await fetchUsageReport(new Date(), 1);
    const period = report.periods[0];
    if (!period) return { health: "unknown", detail: "The gateway returned no data for this month yet." };
    const totalCost = period.byTenant.reduce((sum, r) => sum + r.totalCostUsd, 0);
    const requestCount = period.byTenant.reduce((sum, r) => sum + r.requestCount, 0);
    return {
      health: "ok",
      detail: `${requestCount.toLocaleString()} request(s) billed this month.`,
      metric: { label: "This month", value: money(totalCost) },
      costUsd: totalCost,
    };
  } catch (err) {
    return {
      health: "error",
      detail: err instanceof GatewayReportError ? err.message : "Could not reach the AI Gateway reporting endpoint.",
    };
  }
}

async function checkResend(): Promise<ServiceCheckResult> {
  const key = await getPlatformSetting("resendApiKey");
  if (!key) return { health: "unknown", detail: "RESEND_API_KEY not set." };
  try {
    const res = await fetch("https://api.resend.com/domains", {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (res.status === 401) {
      // A "sending access" key may send but not list domains; that is a valid
      // key, it just cannot supply the default sender.
      const body = (await res.json().catch(() => null)) as { name?: string } | null;
      if (body?.name === "restricted_api_key") {
        return {
          health: "ok",
          detail: "API key is valid (sending only). Set the From address, since this key cannot read your verified domain.",
        };
      }
      return { health: "error", detail: "Resend rejected the API key (401) — it may have been revoked." };
    }
    if (!res.ok) return { health: "warning", detail: `Resend responded with HTTP ${res.status}.` };
    const body = (await res.json().catch(() => null)) as { data?: { name?: string; status?: string }[] } | null;
    const sender = senderFromDomains(body?.data ?? []);
    return {
      health: "ok",
      detail: sender
        ? `API key is valid and Resend is reachable. With the From address blank, mail is sent as ${sender}.`
        : "API key is valid, but Resend has no verified domain yet — mail can't be sent until one is verified.",
    };
  } catch (err) {
    return { health: "error", detail: `Could not reach Resend: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function checkCloudflareEmail(): Promise<ServiceCheckResult> {
  const [accountId, apiToken, provider] = await Promise.all([
    getPlatformSetting("cloudflareAccountId"),
    getPlatformSetting("cloudflareEmailApiToken"),
    getPlatformSetting("emailProvider"),
  ]);
  const active = provider?.trim().toLowerCase() === "cloudflare";
  if (!accountId || !apiToken) {
    return {
      health: active ? "error" : "unknown",
      detail: active
        ? "Email provider is Cloudflare but the account ID or API token is missing — no email can be sent."
        : "CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_EMAIL_API_TOKEN not set.",
    };
  }
  try {
    const { ok, status } = await verifyCloudflareToken({ accountId, apiToken }, CHECK_TIMEOUT_MS);
    if (!ok) {
      return { health: "error", detail: `Cloudflare rejected the API token (HTTP ${status}) — it may have been revoked or expired.` };
    }
    return {
      health: "ok",
      detail: `API token is active${active ? "" : " (not the selected email provider)"}. This does not prove it has the email-sending permission — a test send does.`,
    };
  } catch (err) {
    return { health: "error", detail: `Could not reach Cloudflare: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function checkSmtp(): Promise<ServiceCheckResult> {
  const settings = await getPlatformSettings([...EMAIL_SETTING_KEYS]);
  const active = settings.emailProvider?.trim().toLowerCase() === "smtp";
  const cfg = resolveEmailConfig({ ...settings, emailProvider: "smtp" });
  if (!cfg || cfg.provider !== "smtp") {
    return {
      health: active ? "error" : "unknown",
      detail: active
        ? "Email provider is SMTP but the host, port, From address or user/password pair is missing or invalid — no email can be sent."
        : "SMTP_HOST not set.",
    };
  }
  const result = await verifySmtp(cfg);
  if (!result.ok) {
    return { health: "error", detail: `The mail server refused the connection or login: ${result.detail}` };
  }
  return {
    health: "ok",
    detail: `Connected to ${cfg.host}:${cfg.port} with TLS${cfg.user ? " and logged in" : ""}${active ? "" : " (not the selected email provider)"}. This does not prove the server will relay for the From address — a test send does.`,
  };
}

async function checkDeepgram(): Promise<ServiceCheckResult> {
  const key = await getPlatformSetting("deepgramApiKey");
  if (!key) return { health: "unknown", detail: "DEEPGRAM_API_KEY not set." };
  try {
    const res = await fetch("https://api.deepgram.com/v1/projects", {
      headers: { Authorization: `Token ${key}` },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) {
      return { health: "error", detail: "Deepgram rejected the API key — it may have been revoked." };
    }
    if (!res.ok) return { health: "warning", detail: `Deepgram responded with HTTP ${res.status}.` };
    const json = (await res.json().catch(() => null)) as { projects?: unknown[] } | null;
    const count = Array.isArray(json?.projects) ? json.projects.length : null;
    return {
      health: "ok",
      detail: count !== null ? `API key is valid (${count} project(s) visible).` : "API key is valid and Deepgram is reachable.",
    };
  } catch (err) {
    return { health: "error", detail: `Could not reach Deepgram: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function checkDocumentAI(): Promise<ServiceCheckResult> {
  const enabled = await getPlatformSetting("ocrEnabled");
  if (enabled !== "true") {
    return { health: "unknown", detail: 'OCR is turned off (ocrEnabled is not "true").' };
  }
  const projectId = await getPlatformSetting("gcpProjectId");
  const processorId = await getPlatformSetting("documentAiProcessorId");
  const location = (await getPlatformSetting("documentAiLocation")) || "us";
  if (!projectId || !processorId) {
    return { health: "error", detail: "OCR is on but gcpProjectId or documentAiProcessorId is not set." };
  }
  try {
    const auth = await getCloudPlatformAuth();
    if (!auth) {
      return { health: "error", detail: "No Google Cloud credential configured (service account key or federation)." };
    }
    const accessToken = await auth.getAccessToken();
    if (!accessToken) return { health: "error", detail: "Could not mint a Google Cloud access token." };

    const url = `https://${location}-documentai.googleapis.com/v1/projects/${projectId}/locations/${location}/processors/${processorId}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!res.ok) {
      return {
        health: res.status === 404 ? "error" : "warning",
        detail: `Document AI responded with HTTP ${res.status} for the configured processor.`,
      };
    }
    const json = (await res.json().catch(() => null)) as { state?: string } | null;
    const state = json?.state ?? null;
    return {
      health: state && state !== "ENABLED" ? "warning" : "ok",
      detail: state ? `Processor is reachable and ${state}.` : "Processor is reachable.",
    };
  } catch (err) {
    return { health: "error", detail: `Could not reach Document AI: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * Beyond "is a key saved" — confirms Stripe actually has an enabled webhook
 * endpoint pointed at this deployment, subscribed to the events billing
 * depends on. See `checkStripeWebhook()` for why that's the part worth
 * checking: a purchase can succeed in Stripe while the plan silently never
 * activates if the endpoint is missing, disabled, in the wrong Stripe mode,
 * or short an event type — none of which "a secret key is present" catches.
 */
async function checkStripe(): Promise<ServiceCheckResult> {
  const { health, detail } = await checkStripeWebhook();
  return { health, detail };
}

async function checkVercelBlob(): Promise<ServiceCheckResult> {
  if (!hostedStorageReachable()) {
    return { health: "error", detail: "No BLOB_READ_WRITE_TOKEN or BLOB_STORE_ID configured — platform help videos have nowhere to write. (District files live in each district's own Neon storage, not here.)" };
  }
  return {
    health: "ok",
    detail: "Blob credentials are present. There's no usage-vs-quota API wired up — check storage size in the Vercel dashboard.",
  };
}

/** Vendors with something to actually check. Manual-tier services aren't here — see service-tracking.ts. */
export const LIVE_CHECKS: Record<string, () => Promise<ServiceCheckResult>> = {
  neon: checkNeon,
  "ai-gateway": checkAiGateway,
  stripe: checkStripe,
  resend: checkResend,
  "cloudflare-email": checkCloudflareEmail,
  smtp: checkSmtp,
  deepgram: checkDeepgram,
  "document-ai": checkDocumentAI,
  "vercel-blob": checkVercelBlob,
};

export async function runLiveCheck(id: string): Promise<ServiceCheckResult> {
  const fn = LIVE_CHECKS[id];
  if (!fn) return { health: "unknown", detail: "No automated check for this service." };
  try {
    return await fn();
  } catch (err) {
    return { health: "error", detail: err instanceof Error ? err.message : String(err) };
  }
}
