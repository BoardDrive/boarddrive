/**
 * May a file that arrived with no one to ask be sent to the AI vendor?
 *
 * An upload dialog asks a person. Some paths have no person — a file that came
 * in by email is one — and there the district's consent mode has to answer for
 * them, by the same rule `resolveAiConsent` applies to a routine upload:
 *
 *   - `always`, on public content   → yes. The district has already said that
 *                                     routine uploads may be read without asking.
 *   - `ask`                         → no. Asking is the whole of what it means,
 *                                     and there is no one to ask.
 *   - `never`                       → no, and nobody can override it.
 *   - private section or item       → no. `always` never covers closed-session
 *                                     content, and the administrator override
 *                                     for it is a person deliberately choosing;
 *                                     nothing here can stand in for that.
 *
 * On top of the mode, the capability itself has to be on: plan floor, the
 * district's own toggle and the master AI switch, folded together by
 * `featureEnabled`. Everything is read for an EXPLICIT district. With no request
 * to read one from, the ambient lookups quietly answer for nobody — the AI
 * switch in particular reads as "on".
 *
 * Fails CLOSED: a setting that cannot be read means no.
 *
 * Used twice, deliberately — when the file arrives, and again at the start of
 * the background job. A job can run minutes later, and a district that switched
 * AI off in between must not have its file read.
 */
import { featureEnabled } from "@/lib/features-server";
import { getAttachmentConsentMode, type AttachmentConsentMode } from "@/lib/ai-settings";
import { getTenantById, type Plan } from "@/lib/tenant";

type AiSkipReason = "feature_off" | "consent_mode" | "private_content" | "unavailable";

type AiEligibility = { allowed: true } | { allowed: false; reason: AiSkipReason };

/** The rule, on already-read inputs. */
export function decideAttachmentAi(input: {
  featureOn: boolean;
  mode: AttachmentConsentMode;
  sectionPrivate: boolean;
  itemPrivate: boolean;
}): AiEligibility {
  if (!input.featureOn) return { allowed: false, reason: "feature_off" };
  if (input.mode !== "always") return { allowed: false, reason: "consent_mode" };
  if (input.sectionPrivate || input.itemPrivate) return { allowed: false, reason: "private_content" };
  return { allowed: true };
}

type FileAiCapability = "aiFileDescriptionEnabled" | "aiFileRenameEnabled" | "aiAttachmentSummaryEnabled";

async function anyFeatureEnabled(
  capability: FileAiCapability | readonly FileAiCapability[],
  ctx: { tenantId: string; plan: Plan }
): Promise<boolean> {
  const names = typeof capability === "string" ? [capability] : capability;
  const states = await Promise.all(names.map((name) => featureEnabled(name, ctx)));
  return states.some(Boolean);
}

export async function resolveAttachmentAiEligibility(ctx: {
  tenantId: string;
  /**
   * Which capability the file is being read for. Description
   * (`aiFileDescriptionEnabled`), renaming (`aiFileRenameEnabled`), both on
   * every plan, and the background summary (`aiAttachmentSummaryEnabled`, Pro)
   * are separate switches with the same consent rule, so the caller says which
   * it is about to run. A list means "any of these" — the one name/description
   * call serves both of the first two. Defaults to the summary, which is what
   * this always meant before they were split.
   */
  capability?: FileAiCapability | readonly FileAiCapability[];
  /** Looked up from the registry when omitted — the job does not carry one. */
  plan?: Plan;
  sectionPrivate: boolean;
  itemPrivate: boolean;
}): Promise<AiEligibility> {
  try {
    const plan = ctx.plan ?? (await getTenantById(ctx.tenantId))?.plan;
    if (!plan) return { allowed: false, reason: "unavailable" };
    const [featureOn, mode] = await Promise.all([
      anyFeatureEnabled(ctx.capability ?? "aiAttachmentSummaryEnabled", { tenantId: ctx.tenantId, plan }),
      getAttachmentConsentMode(ctx.tenantId),
    ]);
    return decideAttachmentAi({
      featureOn,
      mode,
      sectionPrivate: ctx.sectionPrivate,
      itemPrivate: ctx.itemPrivate,
    });
  } catch (err) {
    console.error("[attachment-ai] could not resolve AI eligibility (treating as no):", err);
    return { allowed: false, reason: "unavailable" };
  }
}
