/**
 * What the caller hears while nobody is talking and the agent is working.
 *
 * A phone line that goes silent for a few seconds reads as a dropped call, so
 * the bridge fills the gaps itself: a recorded opening line while the session
 * spins up, then a soft two-note pulse every PULSE_INTERVAL_MS for as long as
 * the agent is busy — starting up, looking something up, or composing a reply
 * to what the caller just said. It never plays over the agent or the caller.
 *
 * Everything here is written straight to the Twilio stream. Nothing goes near
 * the model, and nothing on the call is read or stored.
 */
import { linearToMulaw, PHONE_RATE } from "./audio";
import { readFileSync } from "node:fs";

/** Start of one pulse to the start of the next. */
export const PULSE_INTERVAL_MS = 1_200;
/** Pauses shorter than this between turns stay silent, so ordinary beats don't blip. */
export const PULSE_QUIET_MS = 500;
/** A call that has been "working" this long is stuck, not busy; stop the pulse. */
export const PULSE_MAX_MS = 30_000;

const NOTES: ReadonlyArray<{ hz: number; ms: number }> = [
  { hz: 587.33, ms: 110 }, // D5
  { hz: 783.99, ms: 150 }, // G5
];
/** About -16 dBFS: audible on a handset, too quiet to read as speech on a speakerphone. */
const PULSE_LEVEL = 0.16;
const ATTACK_MS = 8;

/** One pulse as raw 8 kHz μ-law: two soft sine notes, each with a quick attack and a decaying tail. */
export function buildPulse(): Buffer {
  const chunks: number[] = [];
  for (const { hz, ms } of NOTES) {
    const samples = Math.round((ms / 1000) * PHONE_RATE);
    const attack = Math.round((ATTACK_MS / 1000) * PHONE_RATE);
    for (let i = 0; i < samples; i++) {
      const rise = Math.min(1, i / attack);
      const fall = Math.exp((-3 * i) / samples);
      const value = Math.sin((2 * Math.PI * hz * i) / PHONE_RATE) * PULSE_LEVEL * rise * fall;
      chunks.push(linearToMulaw(value * 32_767));
    }
  }
  return Buffer.from(chunks);
}

export const PULSE = buildPulse();

/**
 * The recorded opening line, raw 8 kHz μ-law, or null when it has not been
 * recorded. Optional on purpose: without it the call still gets the pulse, and
 * the agent just introduces itself.
 */
export function loadGreeting(url = new URL("../assets/greeting.ulaw", import.meta.url)): Buffer | null {
  try {
    const bytes = readFileSync(url);
    return bytes.length > 0 ? bytes : null;
  } catch {
    return null;
  }
}

export const GREETING = loadGreeting();

const bytesToMs = (bytes: number) => (bytes / PHONE_RATE) * 1000;

export interface HoldSoundDeps {
  /** Write a raw μ-law buffer to the stream. */
  send: (audio: Buffer) => void;
  /** Drop whatever the stream has queued but not yet played. */
  clear: () => void;
  /** When the agent's own audio is expected to finish playing; the pulse waits for it. */
  busyUntil: () => number;
  now?: () => number;
}

export class HoldSound {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private notBefore = 0;
  private startedAt = 0;
  /** When the greeting / the latest pulse we queued is expected to finish playing. */
  private greetingUntil = 0;
  private pulseUntil = 0;
  private readonly now: () => number;

  constructor(private readonly deps: HoldSoundDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Play the opening line now. Returns how long it runs, in ms. */
  playGreeting(audio: Buffer): number {
    const ms = bytesToMs(audio.length);
    this.deps.send(audio);
    this.greetingUntil = this.now() + ms;
    return ms;
  }

  /** The greeting's expected end: the agent's first words queue behind it, so they start no sooner. */
  get greetingEndsAt(): number {
    return this.greetingUntil;
  }

  /** Begin pulsing after `delayMs` (and after anything already queued). No-op if already pulsing. */
  start(delayMs: number) {
    if (this.running) return;
    this.running = true;
    this.startedAt = this.now();
    this.notBefore = this.startedAt + delayMs;
    this.schedule();
  }

  /** Stop pulsing but leave anything already queued to finish: the work is done, nobody was interrupted. */
  release() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Stop pulsing, and cut whatever of ours is still queued, greeting included. */
  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (Math.max(this.greetingUntil, this.pulseUntil) > this.now()) this.deps.clear();
    this.greetingUntil = 0;
    this.pulseUntil = 0;
  }

  /**
   * Agent audio is about to be written: cut a pulse of ours that has not
   * finished playing, so it cannot trail into the agent's first word. The
   * greeting is left to finish — the agent's audio queues behind it — and the
   * pulse loop stays alive, waiting out whatever the agent is saying.
   */
  interrupt() {
    if (this.pulseUntil > this.now()) this.deps.clear();
    this.pulseUntil = 0;
  }

  private schedule() {
    const wait = Math.max(0, Math.max(this.notBefore, this.deps.busyUntil(), this.greetingUntil, this.pulseUntil) - this.now());
    this.timer = setTimeout(() => this.tick(), wait);
  }

  private tick() {
    if (!this.running) return;
    const now = this.now();
    if (now - this.startedAt > PULSE_MAX_MS) {
      this.running = false;
      this.timer = null;
      return;
    }
    // The agent started speaking (or the greeting is still going) since this
    // was scheduled: wait it out instead of playing over it.
    const clearAt = Math.max(this.deps.busyUntil(), this.greetingUntil, this.pulseUntil);
    if (clearAt > now) {
      this.timer = setTimeout(() => this.tick(), clearAt - now);
      return;
    }
    this.deps.send(PULSE);
    this.pulseUntil = now + bytesToMs(PULSE.length);
    this.notBefore = now + PULSE_INTERVAL_MS;
    this.schedule();
  }
}
