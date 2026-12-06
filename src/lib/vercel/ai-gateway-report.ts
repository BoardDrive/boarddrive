/**
 * Reads spend and token usage back out of the Vercel AI Gateway.
 *
 * Requests are tagged at send time (see src/ee/ai/reporting-tags.ts) with the
 * district, the feature, the plan, and the environment. This module asks the
 * gateway's reporting endpoint to group by those dimensions, which is what
 * turns one invoice line into "what did each district cost us last month, and
 * on what".
 *
 * ── Why there is no separate Vercel API token ────────────────────────
 *
 * The reporting endpoint authenticates with the AI Gateway key itself and
 * infers the team from it — the same `aiApiKey` every model call already uses.
 * An account-scoped Vercel API token would read and write every project on the
 * account just to render a settings table, so this deliberately does not take
 * one.
 *
 * ── Scoped to this app ───────────────────────────────────────────────
 *
 * The reporting endpoint is scoped to the whole Vercel TEAM. Every request is
 * therefore filtered to `AI_APP_TAG`, which this app stamps on every call —
 * otherwise another app, a script, or a colleague sharing the gateway shows up
 * as district spend.
 *
 * ── The numbers are the vendor's, not ours ───────────────────────────
 *
 * Cost comes back already computed by the gateway, so it matches the invoice
 * by construction rather than by us maintaining a price table that drifts the
 * next time a model's rate changes. The tradeoff is that this covers gateway
 * spend ONLY: Deepgram transcription, Google TTS (unless `aiModelTts` routes podcast
 * audio through the gateway) and Document AI OCR never
 * touch the gateway and are invisible here (Voyage embeddings and reranking
 * for the policy library DO touch the gateway now — see
 * src/ee/policies/embedder.ts — and show up under their own feature tag). For
 * a district that uploads meeting audio that is a real fraction of its true
 * cost — the UI says so rather than implying the total is complete.
 */
import { getPlatformSetting } from "@/lib/settings";
import { AI_APP_TAG } from "@/lib/constants";

const REPORT_URL = "https://ai-gateway.vercel.sh/v1/report";

/** The reporting endpoint is a dashboard read, not a user-facing request. */
const REQUEST_TIMEOUT_MS = 15_000;

/** How the gateway can slice a report. Only the two we render are listed. */
type GroupBy = "user" | "tag";

/** One row of the report, normalized. Costs are USD; the gateway computes them. */
export interface UsageRow {
  /** The grouping value — a tenant id for `user`, a full tag for `tag`. */
  key: string;
  totalCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  requestCount: number;
}

export interface UsagePeriod {
  /** "YYYY-MM" — identifies the month and orders correctly as a string. */
  month: string;
  /** Inclusive UTC bounds, "YYYY-MM-DD". */
  start: string;
  end: string;
}

export class GatewayReportError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "GatewayReportError";
  }
}

/** True when a gateway key is configured — lets callers render "not set up"
 *  rather than an error. */
export async function reportingConfigured(): Promise<boolean> {
  const key = await getPlatformSetting("aiApiKey");
  return !!key && key.trim().length > 0;
}

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * The last `count` months ending with the one `now` falls in, newest first.
 *
 * The current month is bounded at today rather than at month end — asking for
 * future dates is meaningless and the partial range is what makes the
 * "this month so far" column honest.
 */
export function monthRanges(now: Date, count = 2): UsagePeriod[] {
  const periods: UsagePeriod[] = [];
  for (let back = 0; back < count; back++) {
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    // Day 0 of the following month is the last day of this one, which also
    // gets February and leap years right without a table.
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    periods.push({
      month: iso(first).slice(0, 7),
      start: iso(first),
      end: back === 0 ? iso(now) : iso(last),
    });
  }
  return periods;
}

/** Coerce a metric that may arrive as a number or a numeric string. */
function num(value: unknown): number {
  const n = typeof value === "string" ? Number.parseFloat(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

/**
 * Pull the grouping value out of a row.
 *
 * The field is named after the grouping ("user", "tag"), but the fallbacks
 * cost nothing and mean a rename in a beta API degrades to a missing label
 * rather than a page of blank rows.
 */
function rowKey(row: Record<string, unknown>, groupBy: GroupBy): string | null {
  for (const candidate of [groupBy, "key", "group", "name", "value"]) {
    const v = row[candidate];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return null;
}

/** Unwrap the row array from whichever envelope the endpoint returns. */
function rowsFrom(json: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(json)) return json as Record<string, unknown>[];
  if (json && typeof json === "object") {
    for (const field of ["data", "rows", "report", "results"]) {
      const v = (json as Record<string, unknown>)[field];
      if (Array.isArray(v)) return v as Record<string, unknown>[];
    }
  }
  return null;
}

async function fetchReport(
  period: UsagePeriod,
  groupBy: GroupBy,
  apiKey: string
): Promise<UsageRow[]> {
  // `tags` is a FILTER, not a grouping, and the gateway applies it before
  // aggregation — so every row that comes back is already this app's. Without
  // it the report covers the entire Vercel team: any other app, script, or
  // colleague sharing the gateway would be folded into these districts'
  // numbers. See AI_APP_TAG.
  const url =
    `${REPORT_URL}?start_date=${period.start}&end_date=${period.end}` +
    `&group_by=${groupBy}&tags=${encodeURIComponent(AI_APP_TAG)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
      cache: "no-store",
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new GatewayReportError("The usage report timed out.");
    }
    throw new GatewayReportError("Could not reach the usage reporting endpoint.");
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    // 403 is the expected answer on a Hobby or Pro-trial team — the reporting
    // endpoint is Pro/Enterprise only. Say that rather than "forbidden", or
    // whoever sees it goes looking for a permissions bug that isn't there.
    if (res.status === 403) {
      throw new GatewayReportError(
        "The gateway rejected the usage report (403). Custom Reporting is available " +
          "on Vercel Pro and Enterprise teams; Hobby and Pro-trial cannot use it.",
        403
      );
    }
    if (res.status === 401) {
      throw new GatewayReportError(
        "The gateway rejected the AI API key (401). Check the key in AI settings.",
        401
      );
    }
    throw new GatewayReportError(
      `The usage report failed (${res.status}). ${body.slice(0, 200)}`,
      res.status
    );
  }

  const rows = rowsFrom(await res.json().catch(() => null));
  if (!rows) {
    throw new GatewayReportError("The usage report returned an unrecognized response.");
  }

  const out: UsageRow[] = [];
  for (const row of rows) {
    const key = rowKey(row, groupBy);
    if (!key) continue;
    out.push({
      key,
      totalCostUsd: num(row.total_cost),
      inputTokens: num(row.input_tokens),
      outputTokens: num(row.output_tokens),
      requestCount: num(row.request_count),
    });
  }
  return out;
}

export interface PeriodUsage {
  period: UsagePeriod;
  /** Keyed by tenant id — the `user` we stamp on every request. */
  byTenant: UsageRow[];
  /** Keyed by bare feature name, `feature:` prefix stripped. */
  byFeature: UsageRow[];
}

/**
 * Fetch one month's usage, sliced by district and by feature.
 *
 * The two slices are separate requests because the endpoint groups one
 * dimension at a time. Their totals should agree; if they ever don't, the tag
 * filter below is the thing to suspect.
 */
export async function fetchPeriodUsage(
  period: UsagePeriod,
  apiKey: string
): Promise<PeriodUsage> {
  const [byTenant, tagRows] = await Promise.all([
    fetchReport(period, "user", apiKey),
    fetchReport(period, "tag", apiKey),
  ]);

  // Grouping by tag counts a request once under EVERY tag it carries, so
  // summing all tag rows would multiply the real total by however many tags we
  // stamp. Restricting to the `feature:` namespace fixes that: each request
  // carries exactly one feature tag, so these rows partition the spend.
  const byFeature = tagRows
    .filter((r) => r.key.startsWith("feature:"))
    .map((r) => ({ ...r, key: r.key.slice("feature:".length) }))
    .sort((a, b) => b.totalCostUsd - a.totalCostUsd);

  return { period, byTenant, byFeature };
}

export interface UsageReport {
  generatedAt: string;
  periods: PeriodUsage[];
}

/** Fetch the last `months` months. Throws GatewayReportError on failure. */
export async function fetchUsageReport(now: Date, months = 2): Promise<UsageReport> {
  const apiKey = await getPlatformSetting("aiApiKey");
  if (!apiKey) {
    throw new GatewayReportError("No AI API key is configured.");
  }
  const periods = await Promise.all(
    monthRanges(now, months).map((p) => fetchPeriodUsage(p, apiKey))
  );
  return { generatedAt: now.toISOString(), periods };
}
