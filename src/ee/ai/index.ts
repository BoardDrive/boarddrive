/**
 * AI provider layer.
 *
 * Every model call goes through the Vercel AI Gateway — there is deliberately
 * no provider switch. The gateway is the only path that carries the
 * `zeroDataRetention` flag (see ai/openai-compat.ts), so making it the sole
 * option means zero data retention cannot be silently disabled by changing a
 * setting. Adding a second provider would reintroduce that gap; any new adapter
 * must carry an equivalent retention guarantee before it is wired up here.
 *
 * Note this governs LLM calls only. Google Cloud DLP (ai/redact.ts), Document
 * AI (ai/ocr.ts), and Text-to-Speech (ai/tts.ts) authenticate separately via a
 * service account and are unaffected by this module.
 *
 * All callsites should import from "@/ee" rather than from provider files.
 */

// Re-export text extraction utility
export {
  isFileTextExtractable,
  extractTextFromFile,
  extractRawTextForRedaction,
  warmTextExtractor,
} from "./text-extractor";

// Shared types and TTS cost tracking
export type { SummarySection, WritingSuggestion, PodcastLine } from "./types";
export { addTtsCost } from "./types";

export type {
  MeetingFeedback,
  FeedbackFinding,
  FeedbackSeverity,
  FeedbackCategory,
  FeedbackSection,
  FeedbackAttachment,
  PriorMeetingContext,
} from "./feedback-shared";
export { PRIOR_MEETINGS_FOR_REVIEW } from "./feedback-shared";
export { pickByMatchScores } from "./meeting-match-shared";
export type {
  MinutesReview,
  MinutesFinding,
  MinutesFindingSeverity,
  MinutesFindingCategory,
  MinutesReviewContextArgs,
  MinutesReviewPass,
  DraftMinutesSection,
  DraftMinutesEntry,
  DraftMotion,
} from "./minutes-review-shared";
export type {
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
} from "./minutes-shared";
export type { HelpAnswer, HelpQuestionContext } from "./help-shared";
export { selectHelpTopics } from "./help-rank-shared";
export type { HelpRanking } from "./help-rank-shared";
export type {
  CommandInterpretation,
  CommandInterpretContext,
  CommandVerb,
} from "./command-shared";
export type { MinutesDateReading } from "./minutes-date-shared";
export type { LegalReviewModelResult } from "./openai-compat";
export type { ContractReviewModelResult, ContractChunkInput } from "./openai-compat";
export type { LearningReviewResult, LearningReviewAttachment } from "./openai-compat";
export type { BoardQuestionsReviewResult, BoardQuestionsAttachment } from "./openai-compat";
export type { PolicyCompletionRequest } from "./policy-shared";
export type { AgendaIntakeDraft, AgendaIntakeRequest } from "./agenda-intake-shared";
export { parseJsonResponse } from "./policy-shared";

// ── Model calls ──────────────────────────────────────────────
// Thin pass-through to the gateway adapter. Kept as an explicit re-export list
// rather than `export *` so the public surface of the AI layer stays visible.

export {
  generateFileDescription,
  warmFileDescription,
  nameFromTypedDescription,
  generateItemSummary,
  generateItemLegalReview,
  generateItemContractReview,
  generateItemLearningReview,
  generateItemBoardQuestions,
  summarizeDictation,
  summarizeAttachmentForMeeting,
  generatePodcastScript,
  reviewWriting,
  generateConsentAction,
  generateMeetingMinutes,
  alignAgendaToTranscript,
  generateItemNarratives,
  generateBoardBrief,
  generateMeetingFeedback,
  generateMinutesReview,
  answerHelpQuestion,
  rankHelpTopics,
  checkDocumentPages,
  answerDocumentQuestion,
  checkAttachmentPrivacy,
  scoreSimilarMeetings,
  warmHelpAnswer,
  interpretCommand,
  readMinutesCoverDate,
  completePolicyPrompt,
  completePolicyPromptWithMeta,
  parseAgendaIntake,
} from "./openai-compat";
