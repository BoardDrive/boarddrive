/**
 * Reads Neon compute/storage/transfer usage back out of the consumption
 * history API, per tenant project, and estimates a dollar cost from it.
 *
 * ── Unlike the AI Gateway report, this cost is OURS, not the vendor's ────────
 *
 * The Vercel AI Gateway's reporting endpoint returns cost pre-computed by the
 * gateway (see src/lib/vercel/ai-gateway-report.ts) — it matches the invoice
 * by construction. Neon's consumption API returns only raw metrics (CU-seconds,
 * byte-months, bytes); it does not return a dollar figure. So the cost here is
 * calculated from Neon's published per-metric rates (see NEON_RATES below),
 * which is exactly the kind of self-maintained price table that goes stale the
 * next time Neon changes pricing — the honesty this module owes its callers.
 * The raw metrics themselves ARE the vendor's numbers; only the $ conversion
 * is ours. See https://neon.com/docs/introduction/usage-calculations.
 *
 * ── Scope ─────────────────────────────────────────────────────────────────
 *
 * Every project in NEON_ORG_ID is a tenant project (the control DB lives on a
 * separate, Vercel-integrated project — see src/lib/neon/api.ts), so this
 * covers every district provisioned on Neon. A district whose database was
 * provisioned by falling back to `CREATE DATABASE` on a shared local Postgres
 * server (no NEON_API_KEY/NEON_ORG_ID configured) has no Neon project and
 * never appears here.
 */
import {
  fetchProjectConsumption,
  neonConsumptionConfigured,
  type ConsumptionPeriod,
  type ProjectConsumption,
} from "@/lib/neon/api";

export class NeonUsageError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "NeonUsageError";
  }
}

export interface UsagePeriod {
  /** "YYYY-MM" — identifies the month and orders correctly as a string. */
  month: string;
  /** Inclusive UTC bounds, "YYYY-MM-DD". */
  start: string;
  end: string;
}

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The last `count` months ending with the one `now` falls in, newest first. */
export function monthRanges(now: Date, count = 2): UsagePeriod[] {
  const periods: UsagePeriod[] = [];
  for (let back = 0; back < count; back++) {
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    periods.push({
      month: iso(first).slice(0, 7),
      start: iso(first),
      end: back === 0 ? iso(now) : iso(last),
    });
  }
  return periods;
}

/**
 * Neon's published per-metric rates (Launch/Scale as of the pricing this was
 * written against — see the module docstring on drift risk). Agent matches
 * Scale except compute, which is billed at the Launch rate; its branch
 * allowance isn't documented separately, so it borrows Scale's. Enterprise has
 * no public rate card (custom-negotiated), so it is left out — an Enterprise
 * project's raw usage still shows, with no cost.
 */
interface NeonRates {
  computeUsdPerCuHour: number;
  storageUsdPerGbMonth: number;
  instantRestoreUsdPerGbMonth: number;
  snapshotUsdPerGbMonth: number;
  publicTransferUsdPerGb: number;
  privateTransferUsdPerGb: number | null;
  extraBranchUsdPerMonth: number;
  /** Included branches per project (root branch + this many free children). */
  branchesPerProject: number;
}

const LAUNCH_RATES: NeonRates = {
  computeUsdPerCuHour: 0.106,
  storageUsdPerGbMonth: 0.35,
  instantRestoreUsdPerGbMonth: 0.2,
  snapshotUsdPerGbMonth: 0.09,
  publicTransferUsdPerGb: 0.1,
  privateTransferUsdPerGb: null,
  extraBranchUsdPerMonth: 1.5,
  branchesPerProject: 10,
};

const SCALE_RATES: NeonRates = {
  ...LAUNCH_RATES,
  computeUsdPerCuHour: 0.222,
  privateTransferUsdPerGb: 0.01,
  branchesPerProject: 25,
};

const NEON_RATES: Record<string, NeonRates> = {
  launch: LAUNCH_RATES,
  scale: SCALE_RATES,
  agent: { ...SCALE_RATES, computeUsdPerCuHour: LAUNCH_RATES.computeUsdPerCuHour },
};

const HOURS_PER_BILLING_MONTH = 744;
const BYTES_PER_GB = 1_000_000_000;
const PUBLIC_TRANSFER_FREE_GB = 500;

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

interface RawTotals {
  computeUnitSeconds: number;
  rootBranchBytesMonth: number;
  childBranchBytesMonth: number;
  instantRestoreBytesMonth: number;
  snapshotStorageBytesMonth: number;
  publicNetworkTransferBytes: number;
  privateNetworkTransferBytes: number;
  /** Already allowance-subtracted per timeframe bucket, then summed. */
  billableExtraBranchHours: number;
}

function emptyTotals(): RawTotals {
  return {
    computeUnitSeconds: 0,
    rootBranchBytesMonth: 0,
    childBranchBytesMonth: 0,
    instantRestoreBytesMonth: 0,
    snapshotStorageBytesMonth: 0,
    publicNetworkTransferBytes: 0,
    privateNetworkTransferBytes: 0,
    billableExtraBranchHours: 0,
  };
}

/**
 * Accumulate one project's periods into raw totals for the queried range.
 *
 * The extra-branches allowance is per-hour, so it must be subtracted inside
 * each timeframe bucket (using that bucket's own plan) before summing —
 * subtracting a flat allowance from the grand total after the fact would be
 * wrong whenever a project changed plans mid-range.
 */
function accumulate(periods: ConsumptionPeriod[]): { totals: RawTotals; lastPlan: string | null } {
  const totals = emptyTotals();
  let lastPlan: string | null = null;

  for (const period of periods) {
    const rates = NEON_RATES[period.period_plan];
    lastPlan = period.period_plan;

    for (const bucket of period.consumption) {
      const hours =
        (new Date(bucket.timeframe_end).getTime() - new Date(bucket.timeframe_start).getTime()) /
        (1000 * 60 * 60);
      const byMetric = new Map(bucket.metrics.map((m) => [m.metric_name, num(m.value)]));

      totals.computeUnitSeconds += byMetric.get("compute_unit_seconds") ?? 0;
      totals.rootBranchBytesMonth += byMetric.get("root_branch_bytes_month") ?? 0;
      totals.childBranchBytesMonth += byMetric.get("child_branch_bytes_month") ?? 0;
      totals.instantRestoreBytesMonth += byMetric.get("instant_restore_bytes_month") ?? 0;
      totals.snapshotStorageBytesMonth += byMetric.get("snapshot_storage_bytes_month") ?? 0;
      totals.publicNetworkTransferBytes += byMetric.get("public_network_transfer_bytes") ?? 0;
      totals.privateNetworkTransferBytes += byMetric.get("private_network_transfer_bytes") ?? 0;

      const extraBranchHours = byMetric.get("extra_branches_month") ?? 0;
      const freeAllowanceHours = rates ? (rates.branchesPerProject - 1) * hours : 0;
      totals.billableExtraBranchHours += Math.max(0, extraBranchHours - freeAllowanceHours);
    }
  }
  return { totals, lastPlan };
}

interface CostBreakdown {
  computeUsd: number;
  storageUsd: number;
  instantRestoreUsd: number;
  snapshotUsd: number;
  transferUsd: number;
  extraBranchesUsd: number;
  totalUsd: number;
}

/** Null when the project's plan has no published rate card (e.g. Enterprise). */
function costFrom(totals: RawTotals, plan: string | null): CostBreakdown | null {
  const rates = plan ? NEON_RATES[plan] : undefined;
  if (!rates) return null;

  const computeUsd = (totals.computeUnitSeconds / 3600) * rates.computeUsdPerCuHour;
  const storageGbMonths = (totals.rootBranchBytesMonth + totals.childBranchBytesMonth) / BYTES_PER_GB;
  const storageUsd = storageGbMonths * rates.storageUsdPerGbMonth;
  const instantRestoreUsd =
    (totals.instantRestoreBytesMonth / BYTES_PER_GB) * rates.instantRestoreUsdPerGbMonth;
  const snapshotUsd = (totals.snapshotStorageBytesMonth / BYTES_PER_GB) * rates.snapshotUsdPerGbMonth;

  const publicTransferGb = totals.publicNetworkTransferBytes / BYTES_PER_GB;
  const billablePublicGb = Math.max(0, publicTransferGb - PUBLIC_TRANSFER_FREE_GB);
  const privateTransferGb = totals.privateNetworkTransferBytes / BYTES_PER_GB;
  const transferUsd =
    billablePublicGb * rates.publicTransferUsdPerGb +
    (rates.privateTransferUsdPerGb ? privateTransferGb * rates.privateTransferUsdPerGb : 0);

  const extraBranchMonths = totals.billableExtraBranchHours / HOURS_PER_BILLING_MONTH;
  const extraBranchesUsd = extraBranchMonths * rates.extraBranchUsdPerMonth;

  const totalUsd = computeUsd + storageUsd + instantRestoreUsd + snapshotUsd + transferUsd + extraBranchesUsd;
  return { computeUsd, storageUsd, instantRestoreUsd, snapshotUsd, transferUsd, extraBranchesUsd, totalUsd };
}

export interface NeonUsageRow {
  neonProjectId: string;
  /** Last plan seen for this project in the range; null if the project had no data. */
  plan: string | null;
  computeCuHours: number;
  /** Root + child branch storage only — instant-restore and snapshot storage are folded into cost but not shown as a separate column. */
  storageGbMonths: number;
  transferGb: number;
  /** null when the plan has no published rate card — show raw usage, not a guessed cost. */
  totalCostUsd: number | null;
}

export interface NeonUsagePeriod {
  period: UsagePeriod;
  projects: NeonUsageRow[];
  /** True when the calendar period was cut short by Neon's 60-day daily-granularity lookback limit. */
  truncated: boolean;
}

export interface NeonUsageReport {
  generatedAt: string;
  periods: NeonUsagePeriod[];
}

/**
 * Daily-granularity consumption history only covers the last 60 days,
 * measured from the CURRENT server time — not from billing period
 * boundaries (see docs). "This month + last month" as calendar ranges can
 * therefore fall right on that edge: on the 29th–31st of a month following
 * another long month, last month's day 1 is ~60 days back, which Neon can
 * reject as out of bounds depending on rounding. Clamping `from` one day
 * inside the limit turns that into a quietly-truncated month instead of a
 * failed request for every district.
 */
const DAILY_LOOKBACK_DAYS = 59;

function clampFromForLookback(from: string, now: Date): { from: string; truncated: boolean } {
  const earliest = new Date(now.getTime() - DAILY_LOOKBACK_DAYS * 86_400_000);
  const requested = new Date(`${from}T00:00:00Z`);
  return requested < earliest ? { from: iso(earliest), truncated: true } : { from, truncated: false };
}

async function fetchPeriodUsage(period: UsagePeriod, now: Date): Promise<NeonUsagePeriod> {
  let raw: ProjectConsumption[];
  const { from: clampedFrom, truncated } = clampFromForLookback(period.start, now);
  try {
    // Neon rounds `to` down to the start of its day, so pushing it one day
    // past `period.end` is what actually includes that last day's usage.
    const toExclusive = iso(new Date(new Date(`${period.end}T00:00:00Z`).getTime() + 86_400_000));
    raw = await fetchProjectConsumption(`${clampedFrom}T00:00:00Z`, `${toExclusive}T00:00:00Z`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("(403)")) {
      throw new NeonUsageError(
        "Neon rejected the consumption request (403). Usage-based consumption metrics are " +
          "only available on Launch, Scale, Agent, and Enterprise plans.",
        403
      );
    }
    throw new NeonUsageError(`Could not load Neon consumption history: ${message}`);
  }

  const projects: NeonUsageRow[] = raw.map((p) => {
    const { totals, lastPlan } = accumulate(p.periods);
    const cost = costFrom(totals, lastPlan);
    return {
      neonProjectId: p.project_id,
      plan: lastPlan,
      computeCuHours: totals.computeUnitSeconds / 3600,
      storageGbMonths:
        (totals.rootBranchBytesMonth + totals.childBranchBytesMonth) / BYTES_PER_GB,
      transferGb:
        (totals.publicNetworkTransferBytes + totals.privateNetworkTransferBytes) / BYTES_PER_GB,
      totalCostUsd: cost?.totalUsd ?? null,
    };
  });

  return { period, projects, truncated };
}

/** Fetch the last `months` months of Neon usage. Throws NeonUsageError on failure. */
export async function fetchNeonUsageReport(now: Date, months = 2): Promise<NeonUsageReport> {
  if (!neonConsumptionConfigured()) {
    throw new NeonUsageError("NEON_API_KEY / NEON_ORG_ID are not configured.");
  }
  const periods = await Promise.all(monthRanges(now, months).map((p) => fetchPeriodUsage(p, now)));
  return { generatedAt: now.toISOString(), periods };
}
