import { test } from "node:test";
import assert from "node:assert/strict";
import { linearToMulaw, modelToPhone, mulawToLinear, phoneToModel, resample } from "./audio";

test("μ-law round-trips within its quantization error", () => {
  for (const sample of [0, 1, -1, 100, -100, 1000, -1000, 8000, -8000, 32000, -32000]) {
    const back = mulawToLinear(linearToMulaw(sample));
    // G.711 steps grow with magnitude; ~3% plus a small floor bounds them.
    assert.ok(Math.abs(back - sample) <= Math.abs(sample) * 0.035 + 8, `${sample} -> ${back}`);
  }
});

test("μ-law encodes silence as 0xFF", () => {
  assert.equal(linearToMulaw(0), 0xff);
  assert.equal(mulawToLinear(0xff), 0);
});

test("resampling 8k→24k triples the length and 24k→8k undoes it", () => {
  const input = Int16Array.from({ length: 160 }, (_, i) => Math.round(Math.sin(i / 5) * 10000));
  const up = resample(input, 8000, 24000);
  assert.equal(up.length, 480);
  const down = resample(up, 24000, 8000);
  assert.equal(down.length, 160);
  for (let i = 0; i < input.length; i++) assert.ok(Math.abs(down[i] - input[i]) < 50);
});

test("pcmu mode passes audio through untouched", () => {
  assert.equal(phoneToModel("AAEC", "pcmu"), "AAEC");
  assert.equal(modelToPhone("AAEC", "pcmu"), "AAEC");
});

test("pcm16 mode converts a 20ms Twilio frame both ways", () => {
  const frame = Buffer.alloc(160, 0xff).toString("base64"); // 20ms of μ-law silence
  const pcm = Buffer.from(phoneToModel(frame, "pcm16"), "base64");
  assert.equal(pcm.length, 480 * 2);
  const back = Buffer.from(modelToPhone(pcm.toString("base64"), "pcm16"), "base64");
  assert.equal(back.length, 160);
  assert.ok(back.every((b) => b === 0xff));
});
