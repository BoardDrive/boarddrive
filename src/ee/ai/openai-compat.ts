/**
 * AI provider implementation — Vercel AI Gateway (OpenAI-compatible API).
 *
 * This is the only provider. Every request carries `zeroDataRetention: true`
 * and `disallowPromptTraining: true` (see `gatewayOptions`), which restrict
 * the gateway to routing only through providers under a zero-retention /
 * no-training agreement — request-level enforcement rather than a property of
 * a settings value. The gateway is documented to fail the request (400) if no
 * provider satisfying these constraints is available, rather than silently
 * routing around them. Do not reintroduce a provider switch here without
 * carrying both flags on the new path.
 */
//
// The implementation is split by domain; this module re-exports it so the
// barrels and tests keep one import path. ./gateway.ts holds the shared
// client and request options.
export type { MinutesReasoningEffort } from "./gateway";
export * from "./file-ai";
export * from "./meeting-ai";
export * from "./item-reviews";
export * from "./minutes-ai";
export * from "./assistant-ai";
export * from "./speech-ai";
