/**
 * Static catalog of the paid vendors this deployment depends on, for the
 * platform-admin "Services" dashboard (`/platform/settings/services`).
 *
 * Deliberately just metadata — no status here. `service-checks.ts` decides
 * what each entry's current state is; this file only says what exists and
 * how confidently it can be checked:
 *
 *   "live"       — this app can make a real, free (or already-billed) call
 *                  and know the vendor's actual answer right now.
 *   "configured" — no cheap ping exists, so this only confirms the
 *                  credential/env var is present, not that it still works.
 *   "manual"     — no API at all (a hosting account's own billing state, a
 *                  coding-agent seat). The admin marks it reviewed themselves;
 *                  the dashboard just tracks how stale that mark is.
 *
 * Voyage AI is deliberately NOT listed: the Policy Library moved off it in
 * September 2026 (see src/ee/policies/embedder.ts) onto Gemini + Cohere over
 * the same AI Gateway key every other model call uses. There is nothing
 * Voyage-specific left to check.
 */

export type ServiceCheckKind = "live" | "configured" | "manual";

export interface ServiceDefinition {
  id: string;
  label: string;
  /** 3-5 word description, matches the cost breakdown this dashboard grew out of. */
  description: string;
  checkKind: ServiceCheckKind;
  /** Where an admin goes to see the vendor's own billing/usage truth. */
  dashboardUrl?: string;
}

export const SERVICE_REGISTRY: ServiceDefinition[] = [
  {
    id: "vercel-hosting",
    label: "Vercel",
    description: "App hosting and deployment",
    checkKind: "manual",
    dashboardUrl: "https://vercel.com/dashboard",
  },
  {
    id: "neon",
    label: "Neon",
    description: "Postgres database hosting",
    checkKind: "live",
    dashboardUrl: "https://console.neon.tech",
  },
  {
    id: "vercel-blob",
    label: "Vercel Blob",
    description: "File and attachment storage",
    checkKind: "configured",
    dashboardUrl: "https://vercel.com/dashboard/stores",
  },
  {
    id: "ai-gateway",
    label: "Vercel AI Gateway",
    description: "AI model usage and routing",
    checkKind: "live",
    dashboardUrl: "https://vercel.com/dashboard/ai-gateway",
  },
  {
    id: "stripe",
    label: "Stripe",
    description: "Billing and subscription payments",
    checkKind: "live",
    dashboardUrl: "https://dashboard.stripe.com/webhooks",
  },
  {
    id: "resend",
    label: "Resend",
    description: "Transactional login emails",
    checkKind: "live",
    dashboardUrl: "https://resend.com/overview",
  },
  {
    id: "cloudflare-email",
    label: "Cloudflare Email Service",
    description: "Transactional login emails",
    checkKind: "live",
    dashboardUrl: "https://dash.cloudflare.com",
  },
  {
    id: "smtp",
    label: "SMTP mail server",
    description: "District's own mail relay",
    checkKind: "live",
    dashboardUrl: "https://admin.google.com/ac/apps/gmail/routing",
  },
  {
    id: "deepgram",
    label: "Deepgram",
    description: "Meeting audio transcription",
    checkKind: "live",
    dashboardUrl: "https://console.deepgram.com",
  },
  {
    id: "document-ai",
    label: "Google Document AI",
    description: "OCR for scanned attachments",
    checkKind: "live",
    dashboardUrl: "https://console.cloud.google.com/ai/document-ai",
  },
  {
    id: "coding-agent",
    label: "Coding agent",
    description: "AI-assisted software development",
    checkKind: "manual",
  },
];
