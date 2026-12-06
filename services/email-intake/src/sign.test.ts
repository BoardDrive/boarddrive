import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { signDelivery } from "./sign.ts";
// The app's own verifier. This is the point of the test: not that the Worker
// signs *something*, but that what it signs is what the route accepts.
import { verifyWebhookSignature } from "../../../src/lib/agenda-intake/signature.ts";

const SECRET = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`;

async function delivery(secret: string, body: string, timestamp: number) {
  const id = "msg_test";
  const signature = await signDelivery(secret, id, timestamp, body);
  return new Headers({
    "webhook-id": id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": signature,
  });
}

describe("signDelivery", () => {
  it("produces a signature the app's verifier accepts", async () => {
    const now = Date.now();
    const body = JSON.stringify({ type: "email.received", data: { note: "héllo — ✓" } });
    const headers = await delivery(SECRET, body, Math.floor(now / 1000));
    assert.deepEqual(verifyWebhookSignature(SECRET, headers, body, now), { ok: true });
  });

  it("is refused when the body was changed after signing", async () => {
    const now = Date.now();
    const headers = await delivery(SECRET, '{"a":1}', Math.floor(now / 1000));
    assert.deepEqual(verifyWebhookSignature(SECRET, headers, '{"a":2}', now), {
      ok: false,
      reason: "no_match",
    });
  });

  it("is refused under a different secret", async () => {
    const now = Date.now();
    const other = `whsec_${Buffer.from("ffffffffffffffffffffffffffffffff").toString("base64")}`;
    const headers = await delivery(other, "{}", Math.floor(now / 1000));
    assert.deepEqual(verifyWebhookSignature(SECRET, headers, "{}", now), {
      ok: false,
      reason: "no_match",
    });
  });

  it("accepts a secret pasted with a trailing newline", async () => {
    const now = Date.now();
    const headers = await delivery(`${SECRET}\n`, "{}", Math.floor(now / 1000));
    assert.deepEqual(verifyWebhookSignature(SECRET, headers, "{}", now), { ok: true });
  });
});
