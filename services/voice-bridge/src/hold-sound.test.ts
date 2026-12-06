import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mulawToLinear } from "./audio";
import { HoldSound, PULSE, PULSE_INTERVAL_MS, PULSE_MAX_MS, buildPulse, loadGreeting } from "./hold-sound";

afterEach(() => mock.timers.reset());

/** Advance the mock clock a millisecond at a time, so timers scheduled along the way fire at their own time. */
function advance(ms: number) {
  for (let i = 0; i < ms; i++) mock.timers.tick(1);
}

function rig(busyUntil = () => 0) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const sent: { at: number; bytes: number }[] = [];
  let clears = 0;
  const hold = new HoldSound({
    send: (audio) => sent.push({ at: Date.now(), bytes: audio.length }),
    clear: () => clears++,
    busyUntil,
    now: () => Date.now(),
  });
  return { hold, sent, clears: () => clears, t0: 1_000_000 };
}

test("the pulse is a quiet two-note blip well under a second", () => {
  const pulse = buildPulse();
  assert.equal(pulse.length, 2080); // 110ms + 150ms of 8 kHz audio
  const peak = Math.max(...Array.from(pulse, (b) => Math.abs(mulawToLinear(b))));
  assert.ok(peak > 0.05 * 32_767, "audible");
  assert.ok(peak < 0.2 * 32_767, "soft");
  assert.ok(Math.abs(mulawToLinear(pulse[pulse.length - 1])) < 400, "decays to silence, no click");
  assert.deepEqual(PULSE, pulse);
});

test("a missing greeting file is no greeting, not an error", () => {
  assert.equal(loadGreeting(new URL("./does-not-exist.ulaw", import.meta.url)), null);
});

test("pulses repeat well inside two seconds while busy", () => {
  const { hold, sent, t0 } = rig();
  hold.start(0);
  advance(1);
  advance(PULSE_INTERVAL_MS * 2);
  assert.equal(sent.length, 3);
  assert.equal(sent[1].at - sent[0].at, PULSE_INTERVAL_MS);
  assert.ok(PULSE_INTERVAL_MS < 2000);
  assert.ok(sent[0].at - t0 <= 1, "the first pulse is immediate");
  hold.stop();
});

test("the first pulse honours its start delay", () => {
  const { hold, sent } = rig();
  hold.start(500);
  advance(499);
  assert.equal(sent.length, 0);
  advance(1);
  assert.equal(sent.length, 1);
  hold.stop();
});

test("a pulse waits for the agent's audio to finish and never plays over it", () => {
  let busy = 1_000_000 + 3_000;
  const { hold, sent } = rig(() => busy);
  hold.start(0);
  advance(2_999);
  assert.equal(sent.length, 0);
  // The agent says more after this was scheduled: wait that out too.
  busy = 1_000_000 + 4_500;
  advance(1);
  assert.equal(sent.length, 0);
  advance(1_500);
  assert.equal(sent.length, 1);
  hold.stop();
});

test("interrupt cuts a pulse still playing, release and a finished pulse are left alone", () => {
  const { hold, clears } = rig();
  hold.start(0);
  advance(1);
  hold.interrupt();
  assert.equal(clears(), 1);
  hold.interrupt();
  assert.equal(clears(), 1, "nothing left to cut");

  advance(PULSE_INTERVAL_MS); // next pulse sent
  hold.release();
  assert.equal(clears(), 1, "release lets queued audio finish");
  advance(PULSE_INTERVAL_MS * 3);
  assert.equal(clears(), 1, "and stops pulsing");
});

test("stop cuts everything of ours, the greeting included", () => {
  const { hold, clears } = rig();
  hold.playGreeting(Buffer.alloc(8_000)); // one second
  hold.stop();
  assert.equal(clears(), 1);
});

test("the first pulse waits for the greeting, and an interrupt does not cut the greeting", () => {
  const { hold, sent, clears } = rig();
  const ms = hold.playGreeting(Buffer.alloc(16_000)); // two seconds
  assert.equal(ms, 2000);
  assert.equal(sent.length, 1);
  hold.start(0);
  advance(1_999);
  assert.equal(sent.length, 1, "no pulse over the greeting");
  hold.interrupt();
  assert.equal(clears(), 0, "agent audio queues behind the greeting");
  advance(1);
  assert.equal(sent.length, 2);
  hold.stop();
});

test("a call that has been busy too long stops pulsing", () => {
  const { hold, sent } = rig();
  hold.start(0);
  advance(PULSE_MAX_MS + PULSE_INTERVAL_MS * 2);
  const count = sent.length;
  advance(PULSE_INTERVAL_MS * 5);
  assert.equal(sent.length, count);
  assert.ok(count < PULSE_MAX_MS / PULSE_INTERVAL_MS + 3);
});
