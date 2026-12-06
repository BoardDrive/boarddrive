import type { Plan } from "./tenant";
import { planClears } from "./features";

/**
 * Does this tenant's plan buy AI?
 *
 * That is the whole of what the Pro add-on means — every non-AI capability
 * sits on CORE or PORTAL — so this answers one question: may model calls run
 * for this tenant. True for every plan carrying the Pro add-on (PRO,
 * CORE_PRO, CORE_PORTAL_PRO), not only the one spelled "PRO".
 * The name is unchanged because it is exported to the client through
 * `/api/config/public` and `useRole().isProEnabled`, and renaming it across
 * both surfaces buys nothing.
 *
 * Delegates to `planClears` so the plan table lives in exactly one place —
 * PLANS_CLEARING in features.ts, which is also where a plan is retired.
 *
 * NOT a substitute for a capability check. A route that runs a model gates on
 * `requireFeature(...)`, which folds in this floor, the district's own toggle,
 * and the master AI switch. Reach for this only where there is no registry key
 * to ask about.
 */
export function proEnabled(plan?: Plan): boolean {
  return planClears(plan, "PRO");
}

/**
 * The plans the product sells: no subscription, or the one paid plan with
 * everything in it. The paid plan is stored as `CORE_PORTAL_PRO`, the bundle
 * value that already clears every capability floor. `SOLD_PLANS` in
 * billing/plans.ts is this list in price order; plans.test.ts asserts they
 * agree.
 */
export const planLabels: Record<string, string> = {
  FREE: "Free",
  CORE_PORTAL_PRO: "BoardDrive",
};

/**
 * Names for plans no longer sold, for display only: the retired ladder (until
 * `scripts/remap-legacy-plans.ts` runs) and the add-on bundles a district may
 * still be subscribed to. Each must read as something other than a raw enum
 * value. Not sold, and not assignable.
 */
export const legacyPlanLabels: Record<string, string> = {
  LITE: "Lite",
  DEFAULT: "Default",
  PRO: "Pro",
  CORE: "Core",
  CORE_PORTAL: "Core + Portal",
  CORE_PRO: "Core + Pro",
};

/**
 * Every plan a platform admin may create or move a district onto — exactly
 * what is sold. Its own name so the tenant routes say what they validate;
 * never the retired ladder, never ENTERPRISE.
 */
export const assignablePlanLabels: Record<string, string> = { ...planLabels };

export const planColors: Record<string, { bg: string; text: string }> = {
  FREE: { bg: "var(--surface-container-low)", text: "var(--text-light)" },
  LITE: { bg: "var(--surface-container-low)", text: "var(--text-light)" },
  DEFAULT: { bg: "var(--surface-warm)", text: "var(--text-muted)" },
  PRO: { bg: "var(--primary-100)", text: "var(--primary-900)" },
  CORE: { bg: "var(--surface-container-low)", text: "var(--text-light)" },
  CORE_PORTAL: { bg: "var(--surface-warm)", text: "var(--text-muted)" },
  CORE_PRO: { bg: "var(--primary-100)", text: "var(--primary-900)" },
  CORE_PORTAL_PRO: { bg: "var(--primary-100)", text: "var(--primary-900)" },
};

/**
 * Badge shown for a plan/status/role this build has no entry for.
 *
 * The control DB's `plan` and `tenant_status` enums, and a tenant DB's
 * `users.role`, can legitimately hold a value a running build doesn't know:
 * a branch's migration adds the enum value to the shared database before the
 * code that renders it reaches production. A missing entry has to degrade to
 * a neutral badge — dereferencing `undefined.bg` takes the whole page down.
 */
export const unknownBadge = { bg: "var(--surface-warm)", text: "var(--text-muted)" };

/**
 * Options for a badge `<select>`: every value this build knows, preceded by
 * `current` when it isn't one of them. Without it React renders no selection
 * and the first change silently rewrites the row to whatever sits at the top.
 */
export function badgeOptions(
  labels: Record<string, string>,
  current: string,
  /** A name for `current` when it is not one of `labels` (a retired plan). */
  currentLabel?: string
): { value: string; label: string }[] {
  const known = Object.keys(labels).map((value) => ({ value, label: labels[value] }));
  return labels[current] ? known : [{ value: current, label: currentLabel ?? current }, ...known];
}

export const typeLabels: Record<string, string> = {
  REGULAR: "Regular Board Meeting",
  SPECIAL: "Special Meeting",
  COMMITTEE: "Committee Meeting",
  COMMITTEE_OF_THE_WHOLE: "Committee of the Whole",
  NOTICE_OF_QUORUM: "Notice of Quorum",
};
