/**
 * Pro module — AI, transcription, and summary-generation capabilities.
 *
 * The licensed half of the product. Every build includes it: there is no
 * stripped variant of this repository, and the generator that once produced
 * one was deleted in August 2026 (see CLAUDE.md, "EE Code").
 *
 * IMPORTING: All code outside src/ee/ must import exclusively from
 * "@/ee" — never from "@/ee/ai/..." or "@/ee/pdf/..." directly. That keeps
 * the licensed half behind a single file boundary, which is what any future
 * split would cut on.
 */

// ── AI provider functions ────────────────────────────────────────────────────
export {
  generateFileDescription,
  warmFileDescription,
  nameFromTypedDescription,
  generateItemSummary,
  summarizeDictation,
  reviewWriting,
  generateConsentAction,
  alignAgendaToTranscript,
  isFileTextExtractable,
  extractTextFromFile,
  extractRawTextForRedaction,
  warmTextExtractor,
  answerHelpQuestion,
  rankHelpTopics,
  checkAttachmentPrivacy,
  warmHelpAnswer,
  selectHelpTopics,
  interpretCommand,
  readMinutesCoverDate,
  parseAgendaIntake,
} from "./ai";

export type { HelpAnswer, HelpQuestionContext, HelpRanking, MinutesDateReading } from "./ai";
export type { LegalReviewModelResult } from "./ai";
export type { ContractReviewModelResult } from "./ai";
export type { LearningReviewResult, LearningReviewAttachment } from "./ai";
export type { BoardQuestionsReviewResult, BoardQuestionsAttachment } from "./ai";
export type { CommandInterpretation, CommandInterpretContext, CommandVerb } from "./ai";
export type { AgendaIntakeDraft, AgendaIntakeRequest } from "./ai";

export type {
  SummarySection,
  WritingSuggestion,
  PodcastLine,
  MinutesDetailLevel,
  GenerateMeetingMinutesArgs,
  TranscriptResult,
  TranscriptSegment,
  MinutesOutput,
  MinutesAgendaItem,
  MinutesKeyPoint,
  MinutesMotion,
  MinutesMotionVote,
  MinutesFollowUp,
  MinutesPublicComment,
  MeetingFeedback,
  FeedbackFinding,
  FeedbackSeverity,
  FeedbackCategory,
  FeedbackSection,
  FeedbackAttachment,
  MinutesReview,
  MinutesFinding,
  MinutesFindingSeverity,
  MinutesFindingCategory,
  MinutesReviewContextArgs,
  MinutesReviewPass,
  DraftMinutesSection,
  DraftMinutesEntry,
  DraftMotion,
} from "./ai";

// ── AI provider configuration ────────────────────────────────────────────────
export { AI_PROVIDER_DEFAULTS } from "./ai/provider-defaults";
export type { AIProvider } from "./ai/provider-defaults";

// ── PII redaction (in-process patterns + name detection) ────────────────────
//
// Lives in `@/lib/privacy`, NOT here: it makes no model call and no network
// call, and every district on every plan is redacted — filenames are scrubbed
// on the non-AI ingest path too. A control that runs for FREE tenants is not
// part of the licensed half. Re-exported through the barrel so the EE callers
// that redact before sending keep one import.
export { withPiiTracking, redactPii } from "@/lib/privacy/redact";
export type { PiiCounts, PiiDetail } from "@/lib/privacy/redact";

// ── Dispatch capture (what the provider layer actually sent) ────────────────
export { withAiTracking, withAiDispatchTracking, trackAiDispatch } from "./ai/dispatch";
export type { AiDispatch } from "./ai/dispatch";

// ── Prompt management ────────────────────────────────────────────────────────
export {
  invalidatePromptCache,
  getAllPromptsWithValues,
  PROMPT_REGISTRY,
} from "./ai/prompts";
export type { PromptKey, PromptMeta } from "./ai/prompts";

// ── Text-to-speech ───────────────────────────────────────────────────────────

// ── PDF generation ───────────────────────────────────────────────────────────
export { createBasicBoardAgenda } from "./pdf/agenda-pdf-board";
export { generateBoardPacket } from "./pdf/packet-generator";
export { generateSummaryPdf } from "./pdf/summary-generator";
export type { SummarySectionData, SummaryItemData } from "./pdf/summary-generator";
export { createMotionTrackingSheet } from "./pdf/motion-tracker";
export type { MotionMember, MotionSection } from "./pdf/motion-tracker";

// ── In-house minutes generation pipeline ────────────────────────────────────
export {
  checkYoutubeCaptions,
  SupadataError,
} from "./transcripts";
export { runMinutesPipeline } from "./minutes/pipeline";
export type { MinuteInput, RunMinutesPipelineArgs } from "./minutes/pipeline";
export { buildMinutesModeDocx, buildFinalizedMinutesDocx } from "./minutes/minutes-mode-docx";
export { buildFinalizedMinutesPdf } from "./pdf/finalized-minutes-pdf";
export { aiMinutesSections, buildAiMinutesPdf, buildTranscriptPdf } from "./pdf/minutes-maker-pdf";
export type { AiMinutesEntry, AiMinutesPdfSection } from "./pdf/minutes-maker-pdf";
export type {
  MinutesModeItem,
  MinutesModeSection,
  BuildMinutesModeDocxArgs,
} from "./minutes/minutes-mode-docx";
export {
  alignmentSectionRefs,
} from "./minutes/segmentation";
export type {
  AgendaSectionRef,
  AlignmentFailure,
  AlignmentResult,
  SectionWindow,
  SkeletonLine,
  SuccessfulAlignment,
  UnassignedSpan,
} from "./minutes/segmentation";
export {
  transcriptSegmentsFromRow,
} from "./minutes/transcript-store";
// Read-aloud for the Minute Maker's Transcript dialog, when a run has no
// recording to play.
export { synthesizeTranscriptLine, transcriptSpeechDispatch } from "./ai/tts";
export type {
  MeetingTranscriptRow,
  PersistMeetingTranscriptArgs,
  PersistedMeetingTranscript,
  TranscriptSource,
} from "./minutes/transcript-store";
export type { ItemVersions } from "./minutes/tiers";
export {
  minutesOutputFromJobResult,
} from "./minutes/tiers";
export type {
  Tier,
  Narratives,
  DiscussionEvent,
  DiscussionEventType,
  DiscussionVoice,
  ItemRecord,
  TierSignals,
  RenderedBlock,
  NarrativesRejection,
  SegmentedStoredItem,
} from "./minutes/tiers";
export type {
  GenerateSectionMinutesArgs,
  SectionMinutesResult,
  SectionItemFilterResult,
} from "./minutes/section-generation";

// ── Admin-initiated magic link sign-in ──────────────────────────────────────
export { sendAdminMagicLink, generateAdminMagicLink } from "./auth/send-magic-link";

// ── Policy library (RAG over the district's board policy manuals) ───────────
export { policySearchConfigured } from "./policies/embedder";
export { retrievePolicyChunks, expandToExcerpts } from "./policies/retriever";
export type { RetrievedChunk, PolicyExcerpt } from "./policies/retriever";
export { answerPolicyQuestion } from "./policies/answer";
// "Ask this document" in the file viewer (beta, aiDocumentChatEnabled).
export { askDocument, documentAskStatus } from "./documents/ask-document";
export { sanitizeHistory as sanitizeDocumentChatHistory, MAX_QUESTION_CHARS as DOCUMENT_QUESTION_MAX_CHARS } from "./ai/document-chat-shared";
export type { PolicyAnswer, PolicyCitation } from "./policies/answer";

// ── Background workflow functions ────────────────────────────────────────────
export { attachmentSummaryWorkflow } from "./workflows/attachment-summary";
export type { AttachmentSummaryPayload } from "./workflows/attachment-summary";
export { attachmentDescriptionWorkflow } from "./workflows/attachment-description";
export { describeFileBytes, aiFileName } from "./attachments/describe-stored-attachment";
export { meetingSummaryWorkflow } from "./workflows/meeting-summary";
export type { MeetingSummaryPayload } from "./workflows/meeting-summary";
export { podcastScriptWorkflow } from "./workflows/podcast-script";
export type { PodcastScriptPayload } from "./workflows/podcast-script";
export { segmentedMinutesWorkflow } from "./workflows/segmented-minutes";
export type { SegmentedMinutesPayload, SegmentedMinutesResult } from "./workflows/segmented-minutes";
export { podcastAudioWorkflow } from "./workflows/podcast-audio";
export type { PodcastAudioPayload } from "./workflows/podcast-audio";
export { meetingPublishWorkflow } from "./workflows/meeting-publish";
export type { MeetingPublishPayload } from "./workflows/meeting-publish";
export type { PolicyIndexPayload } from "./workflows/policy-index";
export { startPolicyIndex } from "./policies/start-policy-index";
export { meetingFeedbackWorkflow, itemFeedbackRecheckWorkflow } from "./workflows/meeting-feedback";
export type {
  MeetingFeedbackPayload,
  MeetingFeedbackResult,
  MeetingFeedbackOptions,
} from "./workflows/meeting-feedback";
export { minutesReviewWorkflow } from "./workflows/minutes-review";
export type {
  MinutesReviewPayload,
  MinutesReviewResult,
  MinutesReviewOptions,
} from "./workflows/minutes-review";
export { legalReviewWorkflow } from "./workflows/legal-review";
export type { LegalReviewPayload, StoredLegalReviewContent } from "./workflows/legal-review";
export { contractReviewWorkflow } from "./workflows/contract-review";
export type { ContractReviewPayload, StoredContractReviewContent } from "./workflows/contract-review";
export { learningReviewWorkflow } from "./workflows/learning-review";
export type { LearningReviewPayload, StoredLearningReviewContent } from "./workflows/learning-review";
export { boardQuestionsReviewWorkflow } from "./workflows/board-questions-review";
export type {
  BoardQuestionsReviewPayload,
  StoredBoardQuestionsReviewContent,
} from "./workflows/board-questions-review";

// ── Billing (Stripe) ────────────────────────────────────────────────────────
// `BILLING_AVAILABLE` is the honest answer to "does this build ship billing at
// all". The stub's functions are callable and return null, so a `typeof`
// check cannot tell the two builds apart — this constant can.
export const BILLING_AVAILABLE = true;
export { stripeConfigured, stripeIsTestMode, checkStripeWebhook } from "./billing/stripe";
export type { StripeWebhookCheck } from "./billing/stripe";
export { syncCatalog, getItemPricing, setItemPricing, getItemPriceMap } from "./billing/catalog";
export {
  getBillingSummary,
  createCheckoutSession,
  createPortalSession,
  changePlan,
  cancelPendingChange,
  refreshSubscription,
} from "./billing/subscriptions";
// Pricing groups are deliberately NOT re-exported here: they live in
// `@/lib/billing/pricing-groups` because a public, ungated route (signup) has
// to enrol a FREE district into a county rate. See that module's header.
export { getBillingRecord, saveBillingRecord } from "./billing/state";
export { handleStripeWebhook } from "./billing/webhook";

// ── Phone briefings ─────────────────────────────────────────────────────────
export {
  verifyCallToken,
  normalizePhoneNumber,
  formatPhoneNumber,
  validateTwilioSignature,
  connectStreamTwiml,
  sayAndHangUpTwiml,
  voicemailTwiml,
  redirectTwilioCall,
  hangUpTwilioCall,
  answeredByMachine,
  TERMINAL_CALL_STATUSES,
  getVoiceModel,
  mintRealtimeCredential,
  loadBriefingAgenda,
  loadCallBriefingAgenda,
  buildBriefingInstructions,
  buildBriefingSessionConfig,
  runBriefingTool,
  WRAP_UP_INSTRUCTIONS,
  CALL_WRAP_UP_AFTER_SECONDS,
  CALL_HANG_UP_AFTER_SECONDS,
  END_CALL_TOOL,
  FIND_IN_DOCUMENT_TOOL,
  findInDocument,
  getTwilioConfig,
  getBridgeConfig,
  bridgeAuthorized,
  bridgeHasCapacity,
  resolveCallToken,
  publicOrigin,
  checkBriefingAccess,
  placeBriefingCall,
  checkFeatureRequestAccess,
  placeFeatureRequestCall,
  buildFeatureRequestInstructions,
  runFeatureRequestTool,
  FEATURE_REQUEST_TOOLS,
  FEATURE_REQUEST_GREETING_NOTE,
  FEATURE_REQUEST_WRAP_UP_AFTER_SECONDS,
  FEATURE_REQUEST_HANG_UP_AFTER_SECONDS,
} from "./voice";

// ── Platform review tool (platform admins only; /platform/review) ────────────
export { runReviewChat, reviewModel, MAX_STEPS as REVIEW_MAX_STEPS } from "./review/review-chat";
export type { ReviewTurn, ReviewEvent, ToolCallRecord } from "./review/review-chat";
