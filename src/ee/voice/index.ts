/**
 * Phone calls — "Call me about this meeting" briefings, and feature-request
 * interviews for superusers (feature-request.ts).
 *
 * Twilio places the call, services/voice-bridge carries the audio between
 * Twilio and a realtime speech model on the AI Gateway, and the app stays the
 * only thing that touches tenant data: the bridge fetches its session config
 * and runs every tool through /api/voice/*, authenticated by a per-call token.
 * Design and open questions: docs/phone-briefings.md.
 */
export { signCallToken, verifyCallToken } from "./call-token";
export {
  normalizePhoneNumber,
  formatPhoneNumber,
  validateTwilioSignature,
  placeTwilioCall,
  connectStreamTwiml,
  sayAndHangUpTwiml,
  voicemailTwiml,
  redirectTwilioCall,
  hangUpTwilioCall,
  answeredByMachine,
  TERMINAL_CALL_STATUSES,
} from "./twilio";
export { getVoiceModel, mintRealtimeCredential } from "./gateway-realtime";
export {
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
} from "./briefing";
export { findInDocument } from "./document-search";
export {
  getTwilioConfig,
  getBridgeConfig,
  bridgeAuthorized,
  bridgeHasCapacity,
  resolveCallToken,
  publicOrigin,
} from "./server";
export {
  checkBriefingAccess,
  placeBriefingCall,
  checkFeatureRequestAccess,
  placeFeatureRequestCall,
} from "./place-call";
export {
  buildFeatureRequestInstructions,
  runFeatureRequestTool,
  FEATURE_REQUEST_TOOLS,
  FEATURE_REQUEST_GREETING_NOTE,
  FEATURE_REQUEST_WRAP_UP_AFTER_SECONDS,
  FEATURE_REQUEST_HANG_UP_AFTER_SECONDS,
} from "./feature-request";
