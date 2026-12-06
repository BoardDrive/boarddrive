/**
 * Server-side resolver for the capability registry in `features.ts`.
 *
 * Three questions, three answers, deliberately kept distinct:
 *
 *   visible — the tenant's own toggle, ignoring plan. Drives menu rendering,
 *             so a DEFAULT district still sees a Pro tool it hasn't hidden and
 *             gets a "Pro" badge on it rather than a mysteriously empty menu.
 *   locked  — the tenant's plan is below the capability's `minPlan` floor.
 *   enabled — visible && !locked. The only thing a route should gate on.
 *
 * A beta (`beta: true`) the platform has not granted this district is folded
 * into `visible`: it is hidden, not badged, since there is nothing the
 * district can do to get it. `granted` carries that answer on its own for the
 * settings UI, which must not draw the district's switch for it.
 *
 * Fails closed: no tenant context, an unknown key, or a throwing settings read
 * all resolve to `enabled: false`.
 */
import { NextResponse } from "next/server";
import { getTenantSetting, getTenantSettings } from "@/lib/settings";
import { getTenantById, getTenantContext, type Plan } from "@/lib/tenant";
import { AI_ENABLED_KEY, isAiEnabled } from "@/lib/ai-settings";
import { aiCredentialsAvailable } from "@/lib/ai-credentials";
import { getFreeReleasedMeeting, getFreeReleasedMeetingId } from "@/lib/plan-limits";
import { getTenantDb } from "@/lib/db/tenant-db";
import { upgradePath } from "@/lib/billing/upgrade-path";
import {
  BETA_FEATURE_NAMES,
  betaGranted,
  FEATURE_NAMES,
  getFeatureSpec,
  isFeatureName,
  planClears,
  planLockedMessage,
  type FeatureName,
} from "@/lib/features";

export interface FeatureState {
  /** The tenant's own toggle (plan ignored). Drives menu visibility. */
  visible: boolean;
  /** Plan is below the capability's floor. Drives the upgrade badge. */
  locked: boolean;
  /** visible && !locked — the gate every route should use. */
  enabled: boolean;
  /** The platform has granted this beta to the district. Always true for a non-beta. */
  granted: boolean;
}

const OFF: FeatureState = { visible: false, locked: false, enabled: false, granted: false };

/** Explicit tenant/plan, for cron jobs, scripts, and workflow steps. */
export interface FeatureContext {
  tenantId: string | null;
  plan: Plan;
  /** The meeting the capability is being used on — see `MeetingScope`. */
  meetingId?: string;
}

/**
 * The ambient tenant, plus the meeting a capability is being used on.
 *
 * Only matters for an entry with `freeOnReleasedMeeting`: on FREE it clears
 * its Pro floor for the district's released meeting and no other. A route
 * gating such a capability passes the meeting from its URL:
 *
 *     const gate = await requireFeature("showGenerateNarrative", { meetingId: id });
 *
 * Omitting it is safe — FREE then simply stays locked.
 */
interface MeetingScope {
  meetingId: string;
}

async function resolveContext(ctx?: FeatureContext | MeetingScope): Promise<FeatureContext> {
  if (ctx && "tenantId" in ctx) return ctx;
  try {
    const { id, plan } = await getTenantContext();
    return { tenantId: id, plan, meetingId: ctx?.meetingId };
  } catch {
    return { tenantId: null, plan: "DEFAULT" };
  }
}

/**
 * Does FREE's trial reach this capability on this meeting? Only for an entry
 * marked `freeOnReleasedMeeting`, only with a meeting named, and only when that
 * meeting holds the district's release. Read from the tenant DB directly (not
 * the settings cache) by `getFreeReleasedMeetingId`. Fails closed.
 */
async function freeTrialReaches(
  spec: { freeOnReleasedMeeting?: boolean },
  { tenantId, plan, meetingId }: FeatureContext,
): Promise<boolean> {
  if (!spec.freeOnReleasedMeeting || plan !== "FREE" || !meetingId || !tenantId) return false;
  try {
    return (await getFreeReleasedMeetingId(await getTenantDb(tenantId))) === meetingId;
  } catch {
    return false;
  }
}

/**
 * The district's beta grants, from its registry row (cached 60s with the rest
 * of the row, so a grant change reaches other instances within that window).
 *
 * Read only when the question involves a beta, so resolving a non-beta costs
 * no control-DB lookup. Fails closed: no row, or a lookup that throws, grants
 * nothing.
 */
async function readBetaGrants(tenantId: string): Promise<unknown> {
  try {
    return (await getTenantById(tenantId))?.betaFeatures ?? null;
  } catch {
    return null;
  }
}

/** Fold in a capability's `requires`: off wherever the one it needs is off. */
function withRequirement(own: FeatureState, needed: FeatureState): FeatureState {
  return {
    ...own,
    visible: own.visible && needed.visible,
    enabled: own.enabled && needed.enabled,
  };
}

function readToggle(raw: string | null, fallback: boolean, districtToggle = true): boolean {
  // A capability with no district switch ignores whatever row a district may
  // still have from when it had one.
  if (!districtToggle) return fallback;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return fallback;
}

/**
 * Resolve one capability. Prefer `requireFeature` in routes — this is for the
 * cases that need the `visible` / `locked` split (menus, admin toggles).
 */
export async function resolveFeature(
  name: FeatureName,
  ctx?: FeatureContext | MeetingScope
): Promise<FeatureState> {
  if (!isFeatureName(name)) return OFF;
  const spec = getFeatureSpec(name);
  const resolved = await resolveContext(ctx);
  const { tenantId, plan } = resolved;
  if (!tenantId) return OFF;

  try {
    const [raw, aiOn, grants] = await Promise.all([
      getTenantSetting(name, tenantId),
      spec.requiresAi ? isAiEnabled(tenantId) : Promise.resolve(true),
      spec.beta ? readBetaGrants(tenantId) : Promise.resolve(null),
    ]);
    const granted = betaGranted(name, grants);
    const visible = readToggle(raw, spec.default, spec.districtToggle) && aiOn && granted;
    const locked = !planClears(plan, spec.minPlan) && !(await freeTrialReaches(spec, resolved));
    const own = { visible, locked, enabled: visible && !locked, granted };
    return spec.requires && isFeatureName(spec.requires)
      ? withRequirement(own, await resolveFeature(spec.requires, { tenantId, plan }))
      : own;
  } catch {
    return OFF;
  }
}

/** Boolean shorthand for `resolveFeature(...).enabled`. */
export async function featureEnabled(
  name: FeatureName,
  ctx?: FeatureContext | MeetingScope
): Promise<boolean> {
  return (await resolveFeature(name, ctx)).enabled;
}

/**
 * Route gate. Returns a 403 `NextResponse` when the capability is off, or
 * `null` when the caller may proceed:
 *
 *     const gate = await requireFeature("aiPodcastEnabled");
 *     if (gate) return gate;
 */
export async function requireFeature(
  name: FeatureName,
  ctx?: FeatureContext | MeetingScope
): Promise<NextResponse | null> {
  const state = await resolveFeature(name, ctx);
  if (state.enabled) return null;
  const spec = getFeatureSpec(name);
  // Plan lock and a district toggle are different refusals, and answering a
  // district that simply switched a tool off with upgrade copy made the
  // minutes editor look paywalled when it was not. `code` lets a client tell
  // the two apart without parsing prose.
  if (state.locked) {
    const { plan } = await resolveContext(ctx);
    // A trial tool refused on FREE: say which meeting has the district's one
    // release, so the refusal points somewhere instead of just saying no.
    const released =
      plan === "FREE" && spec.freeOnReleasedMeeting
        ? await getTenantDb()
            .then((db) => getFreeReleasedMeeting(db))
            .catch(() => null)
        : null;
    return NextResponse.json(
      {
        error: planLockedMessage(spec, plan, released),
        code: "plan-locked",
        upgradeUrl: await upgradePath(),
        ...(released ? { releasedMeeting: released } : {}),
      },
      { status: 403 }
    );
  }
  return NextResponse.json(
    {
      error: spec.denied ?? `${spec.label} is turned off for this district.`,
      code: "feature-off",
    },
    { status: 403 }
  );
}

/**
 * Resolve every capability at once. Used by `/api/config/public` and the
 * admin settings page — one round of settings reads, one shared AI lookup.
 */
export async function resolveFeatureStates(
  ctx?: FeatureContext
): Promise<Record<FeatureName, FeatureState>> {
  const resolved = await resolveContext(ctx);
  const { tenantId, plan } = resolved;

  const states = {} as Record<FeatureName, FeatureState>;
  if (!tenantId) {
    for (const name of FEATURE_NAMES) states[name] = OFF;
    return states;
  }

  // ONE round trip for every capability toggle plus the master AI switch.
  //
  // This used to map over FEATURE_NAMES calling the single-key reader, and
  // `getTenantSetting` is a one-key wrapper over `getTenantSettings([key])` —
  // so each of the 30 registry keys issued its OWN `SELECT ... WHERE key IN
  // ($1)` against a table with a handful of rows. Launching them together did
  // not make them one query; it made them 30 concurrent ones. This function is
  // reached from /api/config/public (twice per request), the agenda editor's
  // edit-data route, the item editor and every admin settings page, so a cold
  // settings cache put ~30 round trips on the critical path of nearly every
  // page in the app.
  //
  // `aiEnabled` rides along because every `requiresAi` capability consults it,
  // and a separate round trip to answer one boolean is the same waste.
  // `null` means the read itself failed, which is NOT the same as a tenant
  // with no rows — it has to land exactly where the old per-key catches did:
  // every toggle on its registry default, and the AI switch off.
  const [raw, grants, aiCredentials] = await Promise.all([
    getTenantSettings([...FEATURE_NAMES, AI_ENABLED_KEY], tenantId).catch(() => null),
    BETA_FEATURE_NAMES.length > 0 ? readBetaGrants(tenantId) : Promise.resolve(null),
    aiCredentialsAvailable(),
  ]);

  // Mirrors isAiEnabled()'s rule (absent, or anything but "false", means on),
  // read out of the batch above rather than as its own query. A failed batch
  // resolves it off, matching the `.catch(() => false)` this replaced.
  // isAiEnabled() also reads AI as off with no credential to call with.
  const aiOn = aiCredentials && (raw ? raw[AI_ENABLED_KEY] !== "false" : false);

  // FREE's trial, answered once for the whole batch: only with a meeting
  // named, and only if that meeting holds the district's release.
  const trialMeeting = await freeTrialReaches({ freeOnReleasedMeeting: true }, resolved);

  for (const name of FEATURE_NAMES) {
    const spec = getFeatureSpec(name);
    const granted = betaGranted(name, grants);
    const visible =
      readToggle(raw?.[name] ?? null, spec.default, spec.districtToggle) &&
      (spec.requiresAi ? aiOn : true) &&
      granted;
    const locked =
      !planClears(plan, spec.minPlan) && !(trialMeeting && spec.freeOnReleasedMeeting === true);
    states[name] = { visible, locked, enabled: visible && !locked, granted };
  }

  // After the loop, so every requirement has its own state to read. One level
  // deep by construction (see FeatureSpec.requires), so order does not matter.
  for (const name of FEATURE_NAMES) {
    const needs = getFeatureSpec(name).requires;
    if (needs && isFeatureName(needs)) states[name] = withRequirement(states[name], states[needs]);
  }

  return states;
}
