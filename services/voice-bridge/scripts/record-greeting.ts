/**
 * Record the opening line the bridge plays while a call spins up
 * (assets/greeting.ulaw). Run once, commit the file, and re-run only to change
 * the wording or voice:
 *
 *   AI_GATEWAY_API_KEY=… GREETING_VOICE=<the app's aiVoiceName> npm run record:greeting
 *
 * Use the same voice the phone agent speaks in (Platform settings → AI voice
 * name), so the caller does not hear one person hand off to another. The line
 * is fixed, generic text — no district content ever goes to the speech model.
 * Needs ffmpeg on PATH. The result is raw 8 kHz mono μ-law, the format Twilio
 * Media Streams take, level-normalised and trimmed of leading/trailing silence.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SPEECH_URL = "https://ai-gateway.vercel.sh/v4/ai/speech-model";
// Generic on purpose: it plays before the bridge knows what the call is for
// (an agenda briefing or a feature-request interview).
const TEXT = process.env.GREETING_TEXT ?? "Hello, one moment please.";
const MODEL = process.env.GREETING_MODEL ?? "xai/grok-tts";
const OUT = fileURLToPath(new URL("../assets/greeting.ulaw", import.meta.url));

const key = process.env.AI_GATEWAY_API_KEY;
const voice = process.env.GREETING_VOICE;
if (!key || !voice) {
  console.error("Set AI_GATEWAY_API_KEY and GREETING_VOICE (the app's AI voice name).");
  process.exit(1);
}

const res = await fetch(SPEECH_URL, {
  method: "POST",
  headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "ai-model-id": MODEL },
  body: JSON.stringify({ text: TEXT, voice, outputFormat: "mp3" }),
  signal: AbortSignal.timeout(60_000),
});
if (!res.ok) {
  console.error(`Gateway speech (${MODEL}) returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
  process.exit(1);
}
const { audio } = (await res.json()) as { audio?: string };
if (!audio) {
  console.error("Gateway speech returned no audio");
  process.exit(1);
}

const dir = mkdtempSync(join(tmpdir(), "greeting-"));
try {
  const mp3 = join(dir, "greeting.mp3");
  writeFileSync(mp3, Buffer.from(audio, "base64"));
  execFileSync(
    "ffmpeg",
    [
      "-y", "-loglevel", "error", "-i", mp3,
      "-af", "silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,loudnorm=I=-18:TP=-3",
      "-ar", "8000", "-ac", "1", "-f", "mulaw", OUT,
    ],
    { stdio: "inherit" }
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`Wrote ${OUT} (${(statSync(OUT).size / 8000).toFixed(1)}s). Listen to it, then commit it.`);
