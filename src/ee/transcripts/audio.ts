/**
 * Audio transcription against Deepgram's pre-recorded API.
 *
 * Returns a TranscriptResult with the full text plus timestamped segments.
 * Segments are used by the minutes pipeline to anchor key points and motions
 * to video timestamps.
 *
 * Provider is selected by the `audioSttProvider` setting (default: "deepgram"),
 * model by `audioSttModel` (default: "nova-3").
 *
 * Why this calls Deepgram directly instead of the AI SDK's transcribe():
 *
 *  - **Memory.** transcribe() only takes bytes in memory, so a meeting
 *    recording had to be downloaded whole into the function before a byte went
 *    to Deepgram. A long recording (or a video file, which the upload route
 *    accepts) ran the instance out of memory within seconds and left its job
 *    in PROCESSING. The audio is now piped from Drive to Deepgram as a stream
 *    and never held in full.
 *  - **Retention.** `@ai-sdk/deepgram`'s transcription model has no
 *    `mipOptOut` option — its options schema strips the key, so the opt-out
 *    this file asserted was never actually sent. Building the query string here
 *    is what makes it reach the wire, and audio-retention.test.ts asserts the
 *    URL rather than the options object.
 *
 * Retention: this is the one path that hands a vendor raw meeting audio, which
 * for a closed session is everything said in it. Unlike model calls it does NOT
 * go through the Vercel AI Gateway, so the `zeroDataRetention` flag that
 * ai/openai-compat.ts puts on every LLM request does not reach here — the
 * opt-out has to be asserted per provider, which is why resolveProvider()
 * returns it welded to the endpoint rather than leaving it to the call site.
 */
import { getPlatformSetting } from "@/lib/settings";
import type { TranscriptResult } from "@/ee/ai/minutes-shared";

/** Deepgram's documented ceiling for a pre-recorded upload. */
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024 * 1024;

interface TranscribeAudioInput {
  /**
   * The audio, as a stream (preferred — it is never buffered) or bytes.
   * Deliberately NOT a URL: this used to accept one that was passed through to
   * the provider, which meant an unverified caller-supplied address decided
   * what got fetched. Bytes-or-stream keeps that door shut at the type level —
   * callers must read through a path that has already authorized the source
   * (today, Drive files verified to be parented in the meeting's own draft
   * folder).
   */
  audio: ReadableStream<Uint8Array> | Uint8Array;
  /** Sent as Content-Type; Deepgram also sniffs the container itself. */
  mimeType?: string;
  /** Size in bytes when known (Drive reports it), for logging and the size cap. */
  sizeBytes?: number;
  abortSignal?: AbortSignal;
}

/**
 * Resolve the configured STT endpoint together with the query parameters it
 * must be called with.
 *
 * The parameters travel with the provider on purpose. Formatting flags could
 * live at the call site harmlessly, but the retention opt-out cannot: it is
 * provider-specific (each vendor spells it differently, or not at all), so a
 * shared literal in transcribeAudio() would silently apply Deepgram's answer to
 * whatever provider a district configures next. Returning them from the branch
 * that picks the provider means adding a provider forces an explicit retention
 * decision — the same reason gatewayOptions() in ai/openai-compat.ts is
 * mandatory rather than something a caller remembers.
 */
async function resolveProvider(): Promise<{
  provider: string;
  modelId: string;
  url: string;
  authorization: string;
}> {
  const [provider, modelId] = await Promise.all([
    getPlatformSetting("audioSttProvider").then((v) => v ?? "deepgram"),
    getPlatformSetting("audioSttModel").then((v) => v ?? "nova-3"),
  ]);

  if (provider === "deepgram") {
    const apiKey = await getPlatformSetting("deepgramApiKey");
    if (!apiKey) throw new Error("Deepgram API key not configured (deepgramApiKey setting)");
    const query = new URLSearchParams({
      model: modelId,
      smart_format: "true",
      paragraphs: "true",
      punctuate: "true",
      diarize: "true",
      /**
       * Deepgram enrols hosted API users in its Model Improvement Partnership
       * Program by default, which persists submitted audio to train their
       * models; opting out drops retention to the duration of the request.
       * Deliberately costs money — Deepgram prices MIP participation at a 50%
       * discount, so this is full rate. That is the correct trade for board
       * audio: a closed session is not ours to donate to a vendor's training
       * corpus, and the transcription bill is small next to the disclosure.
       */
      mip_opt_out: "true",
    });
    return {
      provider,
      modelId,
      url: `https://api.deepgram.com/v1/listen?${query.toString()}`,
      authorization: `Token ${apiKey}`,
    };
  }

  throw new Error(`Unsupported audioSttProvider: ${provider}`);
}

interface DeepgramResponse {
  metadata?: { duration?: number } | null;
  results?: {
    channels?: Array<{
      detected_language?: string | null;
      alternatives?: Array<{
        transcript?: string;
        words?: Array<{ word: string; punctuated_word?: string; start: number; end: number }>;
      }>;
    }>;
  } | null;
}

function formatMb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export async function transcribeAudio({
  audio,
  mimeType,
  sizeBytes,
  abortSignal,
}: TranscribeAudioInput): Promise<TranscriptResult> {
  const { provider, modelId, url, authorization } = await resolveProvider();

  const knownSize = audio instanceof Uint8Array ? audio.byteLength : sizeBytes;
  if (knownSize !== undefined && knownSize > MAX_AUDIO_BYTES) {
    throw new Error(
      `The recording is ${formatMb(knownSize)}, larger than the ${formatMb(MAX_AUDIO_BYTES)} ` +
        `the transcription service accepts. Upload an audio-only export (MP3 or M4A) instead.`
    );
  }
  const sourceLabel =
    `${knownSize !== undefined ? formatMb(knownSize) : "unknown size"} ` +
    (audio instanceof Uint8Array ? "buffer" : "stream");

  console.log(`[audio-stt] Transcribing ${mimeType ?? ""} from ${sourceLabel} via ${provider}/${modelId}`);
  const startMs = Date.now();

  // Wrapped so a Uint8Array subclass (Buffer) is not handed to fetch as an
  // ArrayBufferView of a larger pooled ArrayBuffer.
  const body: BodyInit = audio instanceof Uint8Array ? new Blob([new Uint8Array(audio)]) : audio;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: authorization,
      "Content-Type": mimeType || "application/octet-stream",
    },
    body,
    // Required by undici for a streaming request body.
    duplex: "half",
    signal: abortSignal,
  } as RequestInit & { duplex: "half" });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `Transcription failed (${provider} ${res.status}): ${detail.slice(0, 300) || res.statusText}`
    );
  }

  const json = (await res.json()) as DeepgramResponse;
  const channel = json.results?.channels?.[0];
  const alternative = channel?.alternatives?.[0];
  const text = alternative?.transcript ?? "";
  const durationSeconds = json.metadata?.duration ?? undefined;
  // One segment per word, as the AI SDK produced — the pipeline's timestamp
  // anchoring was written against that granularity.
  const segments = alternative?.words?.map((w) => ({
    start: w.start,
    end: w.end,
    text: w.word,
  }));

  const seconds = ((Date.now() - startMs) / 1000).toFixed(1);
  console.log(
    `[audio-stt] Transcribed in ${seconds}s (${text.length.toLocaleString()} chars, ` +
      `segments=${segments?.length ?? 0}, audio=${durationSeconds?.toFixed(0) ?? "?"}s, ` +
      `lang=${channel?.detected_language ?? "?"})`
  );

  if (!text.trim()) throw new Error("Transcription returned empty text");

  return { text, durationSeconds, segments };
}
