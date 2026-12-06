/**
 * The kinds of outbound call the voice pipeline places, stored in
 * `phone_calls.kind`. The kind decides which capability a call token is
 * checked against and which instructions and tools the bridge is handed.
 */
export const PHONE_CALL_KINDS = ["briefing", "feature_request"] as const;
export type PhoneCallKind = (typeof PHONE_CALL_KINDS)[number];
