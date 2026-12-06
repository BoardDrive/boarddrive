/**
 * Audio conversion between the phone line and the realtime model.
 *
 * Twilio Media Streams only speak G.711 μ-law at 8 kHz, base64-encoded, in both
 * directions. If the model accepts `audio/pcmu` at 8 kHz (GATEWAY_AUDIO=pcmu,
 * the default) audio passes straight through. If it does not, GATEWAY_AUDIO=pcm16
 * converts to 16-bit little-endian PCM at 24 kHz, the rate realtime models
 * commonly default to, and back.
 *
 * The resampler is linear interpolation. That is crude for music and fine for
 * narrowband telephone speech, which has nothing above 4 kHz to alias.
 */

export type GatewayAudioMode = "pcmu" | "pcm16";

export const PHONE_RATE = 8_000;
export const PCM16_RATE = 24_000;

const BIAS = 0x84;
const CLIP = 32_635;

/** G.711 μ-law byte → 16-bit linear sample. */
export function mulawToLinear(byte: number): number {
  const u = ~byte & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  const magnitude = (((mantissa << 3) + BIAS) << exponent) - BIAS;
  return sign ? -magnitude : magnitude;
}

/** 16-bit linear sample → G.711 μ-law byte. */
export function linearToMulaw(sample: number): number {
  let s = Math.max(-32_768, Math.min(32_767, Math.round(sample)));
  const sign = s < 0 ? 0x80 : 0;
  if (sign) s = -s;
  if (s > CLIP) s = CLIP;
  s += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

/** Linear-interpolation resample of 16-bit samples. */
export function resample(input: Int16Array, fromRate: number, toRate: number): Int16Array {
  if (fromRate === toRate || input.length === 0) return input;
  const outLength = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const out = new Int16Array(outLength);
  const step = fromRate / toRate;
  for (let i = 0; i < outLength; i++) {
    const pos = i * step;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = pos - i0;
    out[i] = Math.round(input[Math.min(i0, input.length - 1)] * (1 - frac) + input[i1] * frac);
  }
  return out;
}

function pcm16FromBase64(b64: string): Int16Array {
  const buf = Buffer.from(b64, "base64");
  const samples = new Int16Array(Math.floor(buf.length / 2));
  for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(i * 2);
  return samples;
}

function pcm16ToBase64(samples: Int16Array): string {
  const buf = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], i * 2);
  return buf.toString("base64");
}

/** Twilio μ-law payload → what the model is configured to accept. */
export function phoneToModel(payload: string, mode: GatewayAudioMode): string {
  if (mode === "pcmu") return payload;
  const bytes = Buffer.from(payload, "base64");
  const linear = new Int16Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) linear[i] = mulawToLinear(bytes[i]);
  return pcm16ToBase64(resample(linear, PHONE_RATE, PCM16_RATE));
}

/** Model audio chunk → Twilio μ-law payload. */
export function modelToPhone(delta: string, mode: GatewayAudioMode): string {
  if (mode === "pcmu") return delta;
  const narrow = resample(pcm16FromBase64(delta), PCM16_RATE, PHONE_RATE);
  const out = Buffer.alloc(narrow.length);
  for (let i = 0; i < narrow.length; i++) out[i] = linearToMulaw(narrow[i]);
  return out.toString("base64");
}

/** The session's audio format for a mode (@ai-sdk/provider SharedV4AudioFormat). */
export function audioFormat(mode: GatewayAudioMode): { type: string; rate: number } {
  return mode === "pcmu"
    ? { type: "audio/pcmu", rate: PHONE_RATE }
    : { type: "audio/pcm", rate: PCM16_RATE };
}

/** Milliseconds of audio in a Twilio μ-law payload (1 byte per sample). */
export function phonePayloadMs(payload: string): number {
  return (Buffer.from(payload, "base64").length / PHONE_RATE) * 1000;
}
