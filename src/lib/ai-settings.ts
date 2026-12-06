/**
 * The two district-level switches that govern whether AI runs at all.
 *
 * Deliberately in `src/lib` rather than `src/ee`: EE code imports these, but so
 * does the OSS build's ingest path, and `AiDisabledError` has to be the same
 * class in both or `instanceof` stops working. The EE barrel stubs every export
 * to `null` in OSS, which would break that.
 */
import { getTenantSetting } from "@/lib/settings";
import { getTenantId } from "@/lib/tenant";
import { aiCredentialsAvailable } from "@/lib/ai-credentials";

/**
 * Thrown when a model call is attempted while AI is switched off for the
 * district. Callers that already tolerate AI failure (uploads, regeneration)
 * degrade quietly; routes whose entire purpose is an AI call return 403.
 */
export class AiDisabledError extends Error {
  constructor(message = "AI features are turned off for this district") {
    super(message);
    this.name = "AiDisabledError";
  }
}

/**
 * Master switch. **Unset means ON**, unlike every per-feature toggle in this
 * codebase, which are unset-means-off.
 *
 * The asymmetry is intentional and this is the only place it lives: a district
 * that has never seen this setting must not silently lose AI when the feature
 * ships. Read it through this function rather than calling getTenantSetting
 * directly, so the polarity cannot drift.
 */
/**
 * The settings key holding the district's master AI switch.
 *
 * Exported because `resolveFeatureStates` reads it out of its own batched
 * settings query rather than calling `isAiEnabled` — the two encode the same
 * rule ("absent, or anything but the string false, means on") and must not
 * drift apart.
 */
export const AI_ENABLED_KEY = "aiEnabled";

export async function isAiEnabled(tenantId?: string | null): Promise<boolean> {
  let tid = tenantId ?? null;
  if (!tid) {
    tid = await getTenantId().catch(() => null);
  }
  // No tenant context at all (platform-level call): don't block. The per-route
  // auth and plan checks still apply.
  // Nothing to call with (no key, and not on Vercel where the deployment's own
  // token works): AI is off whatever the district chose.
  if (!(await aiCredentialsAvailable())) return false;
  if (!tid) return true;
  const raw = await getTenantSetting(AI_ENABLED_KEY, tid);
  return raw !== "false";
}

/**
 * Who decides whether an attachment's contents may go to the model.
 *
 * - `ask`    — the uploader is asked per file
 * - `always` — attachments go automatically, EXCEPT closed-session content
 *              (the default: unset means this)
 * - `never`  — attachment contents never go, and nobody is asked
 *
 * Every plan chooses for itself. This used to pin plans below Pro to `never`,
 * back when the only thing it governed was the Pro-only attachment pipeline;
 * file description and renaming are now on every plan, so the choice has to be
 * too.
 *
 * **Unset means `always`.** A district that has never chosen gets its uploads
 * read on the way in, with personal information removed first and closed-session
 * files still asking. That is a product decision (file description and renaming
 * are on for every district, and asking on every upload defeats the point), and
 * it is a disclosure default, so it is written down here rather than left to be
 * inferred. A district that wants the question, or no sending at all, picks
 * `ask` or `never` in Settings → AI Tools. The one fallback that is NOT `always`
 * is "no district could be resolved": that stays `ask`, because nothing here can
 * say whose choice it would be.
 *
 * `never` is not the same as turning AI off. It stops attachment *contents*
 * from being sent while leaving item summaries, minutes, and the rest running —
 * which is the shape a district wants when its concern is uploaded documents
 * specifically, not AI in general.
 */
export type AttachmentConsentMode = "ask" | "always" | "never";

export async function getAttachmentConsentMode(
  tenantId?: string | null
): Promise<AttachmentConsentMode> {
  let tid = tenantId ?? null;
  if (!tid) {
    tid = await getTenantId().catch(() => null);
  }
  if (!tid) return "ask";

  const raw = await getTenantSetting("attachmentAiConsentMode", tid);
  return raw === "ask" || raw === "never" ? raw : "always";
}
