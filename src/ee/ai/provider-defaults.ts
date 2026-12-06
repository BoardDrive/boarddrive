/**
 * Single source of truth for AI provider defaults.
 * Imported by both the settings UI and the AI provider implementation.
 *
 * There is deliberately only one provider. Every model call goes through the
 * Vercel AI Gateway, which is the only path carrying the `zeroDataRetention`
 * flag — see src/ee/ai/openai-compat.ts. Adding an entry here reintroduces the
 * possibility of routing district content to a vendor with no retention
 * guarantee, so a new provider needs an equivalent flag before it is added.
 */
export const AI_PROVIDER_DEFAULTS = {
  vercel: {
    // The platform chooses four models (Settings → Pro → AI Models):
    //
    //  - standard (`aiModel`): minutes and the segmentation behind them, item
    //    summaries, podcast scripts, Quality Review, Ask this document, the
    //    targeted Legal / Contract / Learning / Board-questions reviews, the
    //    platform review tool. Legal and Contract used to run on two models
    //    from different vendors side by side; each runs on this one now.
    //  - lite (`aiModelLite`): file descriptions and names, attachment
    //    summaries, help answers, Do It For Me commands, writing review.
    //  - decision (`aiModelDecision`): every call on the gateway's TypeSafe
    //    endpoint — see getDecisionModel().
    //  - voice (`aiModelVoice`): the realtime speech model for phone
    //    briefings. Podcast audio is separate (`aiModelTts` below).
    //
    // Changing vendor on any of them is a settings change, but confirm the
    // gateway honours zero data retention on that route for the new model.
    model: "anthropic/claude-sonnet-5.5",
    modelLite: "anthropic/claude-haiku-4.5",
    modelDecision: "typesafe-ai/jev",
    modelVoice: "spacexai/grok-voice-think-fast-2.0",
    // Text-to-speech for podcast audio. Not applied by default: a blank
    // `aiModelTts` keeps Google Cloud TTS. Suggested value for the setting.
    modelTts: "xai/grok-tts",
  },
} as const;

export type AIProvider = keyof typeof AI_PROVIDER_DEFAULTS;
