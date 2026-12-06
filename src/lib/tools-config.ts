import { isAiEnabled } from "@/lib/ai-settings";
import { resolveFeatureStates, type FeatureState } from "@/lib/features-server";
import { featureEnabledForUser } from "@/lib/feature-allowlist";
import { getTenantSettings } from "@/lib/settings";
import type { FeatureName } from "@/lib/features";
import type { Plan } from "@/lib/types";

type FeatureStates = Record<FeatureName, FeatureState>;

/** The beta-tester allowlists, read as one batch. */
const ALLOWLIST_KEYS = ["commandBarEmails", "aiPhoneBriefingEmails", "aiDocumentChatEmails"];

/**
 * Tenant-level feature toggles that gate the meeting editor's Tools menu.
 * Shared by /api/config/public (client-side refresh) and the edit page's
 * server component (initial render) so the two never drift, and the Tools
 * menu doesn't render empty on first paint while a client fetch is in flight.
 *
 * These are mostly the *visibility* answers — the tenant's own toggles with
 * the master AI switch folded in, plan deliberately ignored. A DEFAULT
 * district still sees a Pro tool it hasn't hidden, rendered with a Pro badge,
 * rather than an item that silently vanishes. The plan question is answered
 * separately by `resolveFeatureStates().locked`, and enforced server-side by
 * `requireFeature()`.
 *
 * With no tenant context every flag resolves false rather than falling back to
 * the registry defaults. That is a deliberate tightening: the only caller that
 * can reach this without a tenant is /api/config/public on an unslugged
 * platform page, which never renders the Tools menu.
 */
export interface ToolsVisibilityConfig {
  /** Master AI switch. When false, every AI tool flag below is also false. */
  aiEnabled: boolean;
  aiItemSummaryEnabled: boolean;
  /** Targeted item reviews (legal, contract, learning, board questions) —
   *  the tabs under the Private note. One switch for all four. */
  aiTargetedReviewEnabled: boolean;
  aiMeetingFeedbackEnabled: boolean;
  /** AI Minutes Review — the minutes editor's AI Review drawer. */
  aiMinutesReviewEnabled: boolean;
  aiPodcastEnabled: boolean;
  aiReviewWritingEnabled: boolean;
  showMoveToReview: boolean;
  showGenerateNarrative: boolean;
  showMotionTracking: boolean;
  showSummary: boolean;
  /** In-app AI help assistant. Opt-in like the other AI features. */
  helpAssistantEnabled: boolean;
  /** "Generate motion" on a consent-agenda section. */
  aiConsentActionEnabled: boolean;
  /**
   * Beta: the "Do It For Me" command panel in the nav rail. Answered PER USER
   * — `commandBarEmails` narrows it to named testers —
   * so it is only trustworthy when the caller passed `userEmail`.
   */
  commandBarEnabled: boolean;
  /**
   * "Call me about this meeting" on the dashboard meeting tiles. Answered PER
   * USER — `aiPhoneBriefingEmails` narrows it to the people a superuser picked
   * in Settings → AI Tools — so it is only trustworthy when the caller passed
   * `userEmail`. Role and meeting status are the tile's own checks.
   */
  aiPhoneBriefingEnabled: boolean;
  /**
   * "Ask this document" in the file viewer. Answered PER USER —
   * `aiDocumentChatEmails` narrows it to people a superuser picked — so it is
   * only trustworthy when the caller passed `userEmail`. Role is the viewer's
   * own check (`canAskDocuments`).
   */
  aiDocumentChatEnabled: boolean;
}

/**
 * @param userEmail  Who is asking. Only `commandBarEnabled`,
 *   `aiPhoneBriefingEnabled` and `aiDocumentChatEnabled` read it, to apply those betas' optional tester
 *   allowlists. Omitting it fails those two flags
 *   closed whenever a list is set — a caller that does not know who it is
 *   asking for cannot claim to be a listed tester. Callers that never surface
 *   any of them (the help pages, the item editor) can leave it out.
 */
export async function getToolsVisibilityWithStates(
  tenantId: string | null,
  plan: Plan = "DEFAULT",
  userEmail?: string | null,
  /** The meeting being edited, where there is one — FREE's trial tools unlock on its released meeting. */
  meetingId?: string
): Promise<{ tools: ToolsVisibilityConfig; states: FeatureStates }> {
  // Two queries, not five. The allowlists are one batched read, and the
  // master AI switch is resolved AFTER the states above rather than beside
  // them: `resolveFeatureStates` reads `aiEnabled` inside its own batch, so by
  // the time it has resolved, `isAiEnabled` is a settings-cache hit. Running
  // it concurrently only raced that same key to the database a second time.
  const [states, emails] = await Promise.all([
    resolveFeatureStates({ tenantId, plan, meetingId }),
    tenantId
      ? getTenantSettings(ALLOWLIST_KEYS, tenantId).catch(() => null)
      : Promise.resolve(null),
  ]);
  const aiOn = await isAiEnabled(tenantId);
  const commandBarEmails = emails?.commandBarEmails ?? null;
  const phoneBriefingEmails = emails?.aiPhoneBriefingEmails ?? null;
  const documentChatEmails = emails?.aiDocumentChatEmails ?? null;

  const tools: ToolsVisibilityConfig = {
    aiEnabled: aiOn,
    aiItemSummaryEnabled: states.aiItemSummaryEnabled.visible,
    aiTargetedReviewEnabled: states.aiTargetedReviewEnabled.visible,
    aiMeetingFeedbackEnabled: states.aiMeetingFeedbackEnabled.visible,
    // `.enabled`, not `.visible`: this one draws a drawer tab beside two
    // working ones, with nowhere to hang a Pro badge and nothing to upsell
    // from — a district below the floor gets no tab rather than a dead one.
    aiMinutesReviewEnabled: states.aiMinutesReviewEnabled.enabled,
    aiPodcastEnabled: states.aiPodcastEnabled.visible,
    aiReviewWritingEnabled: states.aiReviewWritingEnabled.visible,
    showMoveToReview: states.showMoveToReview.visible,
    showGenerateNarrative: states.showGenerateNarrative.visible,
    showMotionTracking: states.showMotionTracking.visible,
    showSummary: states.showSummary.visible,
    helpAssistantEnabled: states.helpAssistantEnabled.visible,
    aiConsentActionEnabled: states.aiConsentActionEnabled.visible,
    // `.enabled`, not `.visible`: unlike a Tools-menu entry there is nothing to
    // upsell here — the panel only reaches controls the user already has — so a
    // district below the floor gets no rail button rather than a badged one.
    // Folded in with the master AI switch because interpreting the sentence is
    // a model call.
    commandBarEnabled:
      aiOn &&
      featureEnabledForUser(
        states.commandBarEnabled.enabled,
        commandBarEmails,
        userEmail
      ),
    // `.enabled`, not `.visible`: a badged tile would dial nobody.
    aiPhoneBriefingEnabled:
      aiOn &&
      featureEnabledForUser(
        states.aiPhoneBriefingEnabled.enabled,
        phoneBriefingEmails,
        userEmail
      ),
    // `.enabled`, not `.visible`: an Ask tab with a Pro badge would answer nothing.
    aiDocumentChatEnabled:
      aiOn &&
      featureEnabledForUser(
        states.aiDocumentChatEnabled.enabled,
        documentChatEmails,
        userEmail
      ),
  };

  return { tools, states };
}

/**
 * The tools config alone — what almost every caller wants.
 *
 * `/api/config/public` is the exception: it returns BOTH this and the raw
 * per-capability states, and used to get them from two separate
 * `resolveFeatureStates` passes in the same handler.
 */
export async function getToolsVisibilityConfig(
  tenantId: string | null,
  plan: Plan = "DEFAULT",
  userEmail?: string | null,
  meetingId?: string
): Promise<ToolsVisibilityConfig> {
  const { tools } = await getToolsVisibilityWithStates(tenantId, plan, userEmail, meetingId);
  return tools;
}
