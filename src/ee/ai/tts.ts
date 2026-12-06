import { TextToSpeechClient, protos } from "@google-cloud/text-to-speech";
import type { PodcastLine } from "./types";
import { addTtsCost } from "./types";
import { synthesizeSpeechViaGateway } from "./openai-compat";
import { getPlatformSetting } from "@/lib/settings";
import {
  federatedAuthClient,
  platformFederationConfigured,
  platformServiceAccountEmail,
} from "@/lib/google/federation";
import { CLOUD_PLATFORM_SCOPES } from "@/lib/google/credentials";

type IVoiceSelectionParams = protos.google.cloud.texttospeech.v1.IVoiceSelectionParams;
type IAudioConfig = protos.google.cloud.texttospeech.v1.IAudioConfig;

// Journey voices — conversational, natural-sounding
const VOICE_ALEX: IVoiceSelectionParams = {
  languageCode: "en-US",
  name: "en-US-Journey-D", // Male
};

const VOICE_JORDAN: IVoiceSelectionParams = {
  languageCode: "en-US",
  name: "en-US-Journey-F", // Female
};

const AUDIO_CONFIG: IAudioConfig = {
  audioEncoding: "MP3",
  speakingRate: 1.0,
  pitch: 0,
};

let cachedClient: TextToSpeechClient | null = null;
let cachedClientKey: string = "";
let cachedClientAt = 0;
const CLIENT_TTL_MS = 60 * 60 * 1000; // Re-create client every hour

async function getClient(): Promise<TextToSpeechClient> {
  // Federated deployments hold no key: hand gax the same impersonating auth
  // client every other Google call in the app uses. Fingerprinted separately so
  // enabling federation swaps the client instead of reusing a key-based one.
  if (platformFederationConfigured()) {
    const now = Date.now();
    if (cachedClient && cachedClientKey === "federated" && now - cachedClientAt < CLIENT_TTL_MS) {
      return cachedClient;
    }
    cachedClient = new TextToSpeechClient({
      authClient: federatedAuthClient(platformServiceAccountEmail()!, CLOUD_PLATFORM_SCOPES),
    });
    cachedClientKey = "federated";
    cachedClientAt = now;
    return cachedClient;
  }

  const keyJson = await getPlatformSetting("googleServiceAccountKey");

  const fingerprint = keyJson ?? "adc";
  const now = Date.now();
  if (cachedClient && cachedClientKey === fingerprint && now - cachedClientAt < CLIENT_TTL_MS) return cachedClient;

  if (keyJson) {
    const credentials = JSON.parse(keyJson);
    cachedClient = new TextToSpeechClient({ credentials });
  } else {
    // ADC for local dev
    cachedClient = new TextToSpeechClient();
  }
  cachedClientKey = fingerprint;
  cachedClientAt = now;
  return cachedClient;
}

/**
 * Generate an MP3 podcast audio file from a podcast script.
 * Synthesizes each line with the appropriate voice and concatenates.
 */
/**
 * Spoken before the hosts, on every rendering.
 *
 * Audio is the one AI output in the product with no surface to label — a
 * listener has no header, no document, no screen. "Alex" and "Jordan" are
 * synthetic voices reading a machine-written script, and nothing in the
 * recording said so.
 *
 * Prepended here, at synthesis, rather than written into the script by the
 * prompt or by the generator. The script is editable in the podcast UI and the
 * prompt is editable by a district SUPERUSER, so anything placed in either can
 * be removed without meaning to. Every rendered file carries this line because
 * every rendered file passes through this loop.
 */
const AUDIO_PROVENANCE =
  "Before we begin: this briefing was written by AI from the meeting agenda, and read by synthetic voices. Please check anything important against the agenda itself.";

// Grok TTS voice ids. Unverified against the gateway; adjust if it rejects them.
const GATEWAY_VOICES = { Alex: "rex", Jordan: "eve" } as const;
const GATEWAY_PRICE_PER_MILLION_CHARS = 4.2;

export async function generatePodcastAudio(
  lines: PodcastLine[],
  /** Passed to the gateway path's master-AI-switch check; see synthesizeSpeechViaGateway. */
  tenantId: string
): Promise<Buffer> {
  // Blank keeps Google. A set model routes to the gateway and fails loudly —
  // no silent fallback to a vendor the platform admin moved away from.
  const gatewayModel = (await getPlatformSetting("aiModelTts"))?.trim() || "";
  const client = gatewayModel ? null : await getClient();
  const audioChunks: Buffer[] = [];

  // Not part of `lines`: the caller's script is what the editor round-trips,
  // and injecting a line into it would show up there as something to delete.
  const spoken: PodcastLine[] = [
    { speaker: "Alex", text: AUDIO_PROVENANCE },
    ...lines,
  ];

  console.log(`[tts] Generating audio for ${spoken.length} lines (1 provenance + ${lines.length} script) via ${gatewayModel || "google"}`);
  const startMs = Date.now();

  for (const line of spoken) {
    if (gatewayModel) {
      audioChunks.push(
        await synthesizeSpeechViaGateway({
          model: gatewayModel,
          voice: GATEWAY_VOICES[line.speaker],
          text: line.text,
          tenantId,
        })
      );
      continue;
    }

    const voice = line.speaker === "Alex" ? VOICE_ALEX : VOICE_JORDAN;

    const [response] = await client!.synthesizeSpeech({
      input: { text: line.text },
      voice,
      audioConfig: AUDIO_CONFIG,
    });

    if (response.audioContent) {
      audioChunks.push(Buffer.from(response.audioContent as Uint8Array));
    }
  }

  const durationSec = ((Date.now() - startMs) / 1000).toFixed(1);
  const totalBytes = audioChunks.reduce((n, c) => n + c.length, 0);
  // Counted over `spoken`, not `lines` — the provenance line is synthesized
  // and billed like any other, and a cost figure that omits it is wrong.
  const totalChars = spoken.reduce((n, l) => n + l.text.length, 0);
  const ttsCost = gatewayModel
    ? addTtsCost(totalChars, GATEWAY_PRICE_PER_MILLION_CHARS)
    : addTtsCost(totalChars);
  console.log(
    `[tts] Audio generated in ${durationSec}s | ${spoken.length} segments | ${totalChars.toLocaleString()} chars | ${(totalBytes / 1024 / 1024).toFixed(1)} MB | est. cost: $${ttsCost.toFixed(4)}`
  );

  // Concatenate MP3 chunks — MP3 frames are independently decodable,
  // so simple concatenation works without re-encoding.
  return Buffer.concat(audioChunks);
}

/**
 * One line of a meeting transcript, read aloud for the Minute Maker's
 * Transcript dialog when the run has no recording to play (a transcript file,
 * or an upload past its 90 days).
 *
 * Same vendor choice as the podcast: blank `aiModelTts` keeps Google, a set
 * model goes through the gateway with its zero-retention flags. Unlike the
 * podcast there is no provenance line: this is not AI-written content, it is
 * the district's own transcript read back to the superuser looking at it, and
 * the dialog labels the voice as synthetic on screen.
 *
 * The caller owns the AI switch, the daily allowance and the disclosure row;
 * the Google path here does not check them.
 */
export async function synthesizeTranscriptLine(text: string, tenantId: string): Promise<Buffer> {
  const gatewayModel = (await getPlatformSetting("aiModelTts"))?.trim() || "";
  if (gatewayModel) {
    return synthesizeSpeechViaGateway({
      model: gatewayModel,
      voice: GATEWAY_VOICES.Jordan,
      text,
      tenantId,
      feature: "transcript-speech",
    });
  }
  const client = await getClient();
  const [response] = await client.synthesizeSpeech({
    input: { text },
    voice: VOICE_JORDAN,
    audioConfig: AUDIO_CONFIG,
  });
  if (!response.audioContent) throw new Error("Text-to-speech returned no audio");
  return Buffer.from(response.audioContent as Uint8Array);
}

/** Which vendor `synthesizeTranscriptLine` will send to, for the disclosure row. */
export async function transcriptSpeechDispatch(): Promise<{ provider: string; model: string }> {
  const gatewayModel = (await getPlatformSetting("aiModelTts"))?.trim() || "";
  return gatewayModel
    ? { provider: "vercel-ai-gateway", model: gatewayModel }
    : { provider: "google-cloud-tts", model: String(VOICE_JORDAN.name) };
}
