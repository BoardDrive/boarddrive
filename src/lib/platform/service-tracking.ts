/**
 * Admin-entered state for the Services dashboard: when a "manual"/"configured"
 * service was last confirmed by a human, and an optional self-set monthly
 * budget for the services that report a real dollar figure (Neon, AI Gateway).
 *
 * Stored as one JSON blob under a single platform setting rather than one row
 * per service — this is a handful of small values with no query need of their
 * own, so a table (or N settings rows) would be more machinery than the data
 * warrants. `serviceHealthTracking` has no env fallback (see ENV_FALLBACKS in
 * src/lib/settings.ts): it names state the code writes, not a credential.
 */
import { getPlatformSetting, setPlatformSetting } from "@/lib/settings";

const TRACKING_KEY = "serviceHealthTracking";

/** A mark or a budget older/unset past this many days reads as "needs a look". */
export const STALE_REVIEW_DAYS = 30;

export interface ServiceTrackingEntry {
  lastReviewedAt?: string;
  monthlyBudgetUsd?: number;
}

export type ServiceTracking = Record<string, ServiceTrackingEntry>;

export async function getServiceTracking(): Promise<ServiceTracking> {
  const raw = await getPlatformSetting(TRACKING_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as ServiceTracking) : {};
  } catch {
    return {};
  }
}

async function saveServiceTracking(tracking: ServiceTracking): Promise<void> {
  await setPlatformSetting(TRACKING_KEY, JSON.stringify(tracking));
}

export async function markServiceReviewed(id: string): Promise<ServiceTracking> {
  const tracking = await getServiceTracking();
  tracking[id] = { ...tracking[id], lastReviewedAt: new Date().toISOString() };
  await saveServiceTracking(tracking);
  return tracking;
}

/** Pass null to clear a previously-set budget. */
export async function setServiceBudget(
  id: string,
  monthlyBudgetUsd: number | null
): Promise<ServiceTracking> {
  const tracking = await getServiceTracking();
  const existing = tracking[id] ?? {};
  if (monthlyBudgetUsd === null) {
    delete existing.monthlyBudgetUsd;
  } else {
    existing.monthlyBudgetUsd = monthlyBudgetUsd;
  }
  tracking[id] = existing;
  await saveServiceTracking(tracking);
  return tracking;
}

export function daysSince(iso: string | undefined): number | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;
  return Math.floor((Date.now() - then) / (1000 * 60 * 60 * 24));
}
