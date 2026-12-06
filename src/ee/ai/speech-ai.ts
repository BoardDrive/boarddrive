/** Text-to-speech through the gateway speech endpoint (podcast audio). */
import { gatewayAuthHeaders, resolveGatewayCredential } from "@/lib/ai-credentials";
import { AiDisabledError, isAiEnabled } from "@/lib/ai-settings";
import { gatewayOptions } from "./gateway";

/**
 * The gateway's speech endpoint. It is NOT OpenAI-compatible: there is no
 * `/v1/audio/speech` on the gateway (the OpenAI client's
 * `audio.speech.create()` 404s there), so this is called with `fetch`. The
 * model goes in the `ai-model-id` header and the audio comes back base64 in
 * JSON. https://vercel.com/docs/ai-gateway/modalities/text-to-speech
 */
const SPEECH_MODEL_URL = "https://ai-gateway.vercel.sh/v4/ai/speech-model";

/** One line is a sentence or two; this bounds a stuck request, not a slow one. */
const SPEECH_TIMEOUT_MS = 60_000;

/**
 * One line of podcast audio as MP3, from a Gateway speech model (`aiModelTts`).
 * Goes through gatewayOptions() like every other model call, so the
 * zero-retention/no-training flags, the dispatch note and the usage tags all
 * apply, and refuses when AI is off just as getClient() would. Throws on
 * failure: the podcast-audio workflow step owns retry and job status.
 */
export async function synthesizeSpeechViaGateway(args: {
  model: string;
  voice: string;
  text: string;
  /**
   * The district the audio is for. Required: the only caller is the
   * podcast-audio workflow step, which has no request context, and
   * `isAiEnabled()` with no district finds none and answers "on".
   */
  tenantId: string;
  /** Usage tag. Defaults to the podcast, the original caller. */
  feature?: "podcast-audio" | "transcript-speech";
}): Promise<Buffer> {
  if (!(await isAiEnabled(args.tenantId))) throw new AiDisabledError();
  const cred = await resolveGatewayCredential();
  if (!cred) throw new Error("AI gateway API key is not configured");
  const options = await gatewayOptions(args.feature ?? "podcast-audio", args.model);

  const res = await fetch(SPEECH_MODEL_URL, {
    method: "POST",
    headers: {
      ...gatewayAuthHeaders(cred),
      "Content-Type": "application/json",
      "ai-model-id": args.model,
    },
    body: JSON.stringify({
      text: args.text,
      voice: args.voice,
      outputFormat: "mp3",
      ...options,
    }),
    signal: AbortSignal.timeout(SPEECH_TIMEOUT_MS),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`Gateway speech (${args.model}) returned ${res.status}: ${detail}`);
  }
  const json = (await res.json()) as { audio?: string; warnings?: unknown[] };
  if (json.warnings?.length) {
    console.warn(`[openai-compat] synthesizeSpeechViaGateway: ${args.model} warnings:`, json.warnings);
  }
  if (!json.audio) throw new Error(`Gateway speech (${args.model}) returned no audio`);
  return Buffer.from(json.audio, "base64");
}
