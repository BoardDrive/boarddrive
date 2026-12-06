/**
 * Per-request attribution for the Vercel AI Gateway's usage reporting.
 *
 * The gateway breaks spend down by `user` and by `tags`, which is what lets a
 * single platform key answer "what did this district cost us last month, on
 * which features" — without provisioning a gateway key per tenant (a new
 * encrypted credential in the rotation runbook, and a hard failure on any path
 * that cannot resolve its tenant) and without keeping a second, less
 * authoritative copy of the numbers in our own database.
 *
 * ── Tag values are never user-supplied ──────────────────────────────
 *
 * Every value here comes from a fixed enum or from a registry field (slug,
 * plan). Never from a filename, an item title, or any other string a district
 * user typed. Those are precisely the values `redactPii()` exists to keep out
 * of a vendor's hands, and a reporting tag reaches the vendor just as surely as
 * the prompt does — while bypassing the redactor completely.
 *
 * This rules out the obvious shortcut of reusing the `logUsage` labels, which
 * interpolate exactly that: `Attachment summary (${fileName})`,
 * `Item summary (${title})`. Those labels stay in the local log line; the tag
 * is chosen from `AI_FEATURES` at each call site instead. Interpolated labels
 * would also blow the 64-character limit and give the report unbounded tag
 * cardinality.
 *
 * ── Failure is never fatal ──────────────────────────────────────────
 *
 * Attribution is accounting, and accounting must not be able to fail a
 * district's minutes run. Every lookup here degrades to "unattributed" rather
 * than throwing, and the caller keeps the zero-retention flags regardless.
 * Unattributed calls are tagged as such and warned about, so a gap shows up as
 * a visible line in the usage report instead of silently vanishing into the
 * total.
 */
import { getAiUsageContext, type AiTrigger } from "@/lib/ai-usage-context";
import { getTenantById, getTenantContext } from "@/lib/tenant";
import { AI_APP_TAG } from "@/lib/constants";

/**
 * One value per generation function in the src/ee/ai/*-ai.ts modules (re-exported by `openai-compat.ts`). This is the
 * dimension the pricing model is read along, so it is a closed set rather than
 * a free string — a typo would silently create a new line item.
 */
export const AI_FEATURES = [
  "file-description",
  "file-naming",
  "attachment-summary",
  "item-summary",
  "item-legal-review",
  "item-contract-review",
  "item-learning-review",
  "item-board-questions",
  "dictation-summary",
  "consent-action",
  "writing-review",
  "meeting-feedback",
  "minutes-review",
  "podcast-script",
  "podcast-audio",
  "transcript-speech",
  "minutes",
  "minutes-segmentation",
  "minutes-item-narratives",
  "board-brief",
  "help",
  "help-ranking",
  "phone-document-search",
  "document-chat",
  "attachment-privacy-check",
  "meeting-match",
  "minutes-date-check",
  "policy-index",
  "policy-ask",
  "command-bar",
  "agenda-intake",
  "platform-review",
] as const;

export type AiFeature = (typeof AI_FEATURES)[number];

/** Gateway limits: at most 10 tags of 1–64 chars, and a 256-char user. */
const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 64;
const MAX_USER_LENGTH = 256;

const UNATTRIBUTED = "unattributed";

export interface GatewayReporting {
  user: string;
  tags: string[];
}

/**
 * Coerce a tag into the gateway's accepted shape.
 *
 * Slugs are `varchar(100)` in the registry, so truncation is reachable with an
 * ordinary district name — not a theoretical guard.
 */
export function sanitizeTag(raw: string): string {
  const cleaned = raw
    .replace(/[^A-Za-z0-9._:/-]/g, "-")
    .slice(0, MAX_TAG_LENGTH);
  return cleaned.length > 0 ? cleaned : UNATTRIBUTED;
}

interface Attribution {
  tenantId: string | null;
  tenantSlug: string | null;
  plan: string | null;
  trigger: AiTrigger;
}

const UNKNOWN: Attribution = {
  tenantId: null,
  tenantSlug: null,
  plan: null,
  trigger: "request",
};

/**
 * Who this call belongs to.
 *
 * An explicit context wins: a workflow step knows its tenant, and the ambient
 * header lookup would return null (multi-tenant) or the wrong district's
 * default (single-tenant) outside a request.
 */
async function resolveAttribution(): Promise<Attribution> {
  const explicit = getAiUsageContext();
  if (explicit) {
    const tenant = await getTenantById(explicit.tenantId).catch(() => null);
    return {
      tenantId: explicit.tenantId,
      tenantSlug: tenant?.slug ?? null,
      plan: tenant?.plan ?? null,
      trigger: explicit.trigger,
    };
  }

  try {
    const ctx = await getTenantContext();
    // `getTenantContext()` reports plan "DEFAULT" alongside a null id when it
    // cannot resolve a tenant. Carrying that through would file unattributed
    // spend under a real plan and quietly overstate what DEFAULT districts
    // cost — which is the exact question this reporting exists to answer.
    if (!ctx.id) return UNKNOWN;
    return { tenantId: ctx.id, tenantSlug: ctx.slug, plan: ctx.plan, trigger: "request" };
  } catch {
    return UNKNOWN;
  }
}

/**
 * Preview deploys share the control DB and this same gateway key, so without
 * an environment tag a branch deployment's spend is indistinguishable from a
 * district's real usage in the report.
 */
function environment(): string {
  return process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development";
}

/**
 * Build the `user` + `tags` pair for one model call.
 *
 * `extraTags` carries dimensions that apply to a single feature — today only
 * the minutes detail level, which is the largest cost multiplier in the app
 * (a `legal` run asks for 60k output tokens where `brief` does not). It stays
 * a separate tag rather than being folded into the feature slug so that
 * "all minutes, any detail" is still one filter.
 */
export async function buildGatewayReporting(
  feature: AiFeature,
  extraTags: string[] = []
): Promise<GatewayReporting> {
  const attribution = await resolveAttribution();

  if (!attribution.tenantId) {
    console.warn(
      `[ai-reporting] Unattributed ${feature} call — this spend will not roll up ` +
        `to a district in the gateway usage report`
    );
  }

  const tags = [
    ...new Set(
      [
        // First, and on every request without exception: the reporting endpoint
        // is scoped to the whole Vercel team, so this tag is the only thing that
        // separates our spend from anything else sharing that gateway. A request
        // that misses it is invisible to the usage panel.
        AI_APP_TAG,
        `tenant:${attribution.tenantSlug ?? UNATTRIBUTED}`,
        `feature:${feature}`,
        `plan:${attribution.plan ?? "unknown"}`,
        `env:${environment()}`,
        `trigger:${attribution.trigger}`,
        ...extraTags,
      ].map(sanitizeTag)
    ),
  ].slice(0, MAX_TAGS);

  return {
    // The id rather than the slug: stable across a district rename, so a
    // renamed tenant's history stays one series. The slug rides along as a tag
    // to keep the dashboard readable without a lookup.
    user: (attribution.tenantId ?? UNATTRIBUTED).slice(0, MAX_USER_LENGTH),
    tags,
  };
}
