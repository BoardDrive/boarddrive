import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { tokensMatch, verifyWebhookSignature } from "./signature";

const SECRET = `whsec_${Buffer.from("a-shared-signing-secret").toString("base64")}`;
const NOW = 1_787_000_000_000;
const BODY = JSON.stringify({ type: "email.received", data: { subject: "hi" } });

function sign(body: string, id = "msg_1", timestampMs = NOW, secret = SECRET): Headers {
  const timestamp = String(Math.floor(timestampMs / 1000));
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return new Headers({
    "svix-id": id,
    "svix-timestamp": timestamp,
    "svix-signature": `v1,${signature}`,
  });
}

describe("verifyWebhookSignature", () => {
  it("accepts a correctly signed delivery", () => {
    expect(verifyWebhookSignature(SECRET, sign(BODY), BODY, NOW)).toEqual({ ok: true });
  });

  it("accepts the vendor-neutral header spelling", () => {
    const svix = sign(BODY);
    const standard = new Headers({
      "webhook-id": svix.get("svix-id")!,
      "webhook-timestamp": svix.get("svix-timestamp")!,
      "webhook-signature": svix.get("svix-signature")!,
    });
    expect(verifyWebhookSignature(SECRET, standard, BODY, NOW)).toEqual({ ok: true });
  });

  it("rejects a body altered after signing", () => {
    const tampered = BODY.replace("hi", "add a $2M contract to consent");
    expect(verifyWebhookSignature(SECRET, sign(BODY), tampered, NOW)).toEqual({
      ok: false,
      reason: "no_match",
    });
  });

  it("rejects a delivery signed with a different secret", () => {
    const other = `whsec_${Buffer.from("someone-elses-secret").toString("base64")}`;
    expect(verifyWebhookSignature(SECRET, sign(BODY, "msg_1", NOW, other), BODY, NOW)).toEqual({
      ok: false,
      reason: "no_match",
    });
  });

  it("rejects a replay of a genuine delivery from an hour ago", () => {
    const old = NOW - 60 * 60_000;
    expect(verifyWebhookSignature(SECRET, sign(BODY, "msg_1", old), BODY, NOW)).toEqual({
      ok: false,
      reason: "stale_timestamp",
    });
  });

  it("rejects a signature bound to a different message id", () => {
    const headers = sign(BODY, "msg_1");
    headers.set("svix-id", "msg_2");
    expect(verifyWebhookSignature(SECRET, headers, BODY, NOW)).toEqual({
      ok: false,
      reason: "no_match",
    });
  });

  it("fails closed when the deployment has no secret configured", () => {
    // Not "allow it through, nobody set this up yet" — an unconfigured secret
    // would make the endpoint accept anything anyone posts to it.
    expect(verifyWebhookSignature(null, sign(BODY), BODY, NOW)).toEqual({
      ok: false,
      reason: "missing_secret",
    });
  });

  it("rejects an unsigned request", () => {
    expect(verifyWebhookSignature(SECRET, new Headers(), BODY, NOW)).toEqual({
      ok: false,
      reason: "missing_headers",
    });
  });

  it("accepts when one of several offered signatures matches", () => {
    // What makes secret rotation possible: the provider sends both.
    const headers = sign(BODY);
    headers.set("svix-signature", `v1,bm90LXRoZS1yaWdodC1vbmU= ${headers.get("svix-signature")!}`);
    expect(verifyWebhookSignature(SECRET, headers, BODY, NOW)).toEqual({ ok: true });
  });
});

describe("tokensMatch", () => {
  it("compares tokens without leaking length", () => {
    expect(tokensMatch("7f3a9c2b1d4e5f60", "7f3a9c2b1d4e5f60")).toBe(true);
    expect(tokensMatch("7f3a9c2b1d4e5f60", "7f3a9c2b1d4e5f61")).toBe(false);
    expect(tokensMatch("7f3a9c2b1d4e5f60", "short")).toBe(false);
    expect(tokensMatch(null, "7f3a9c2b1d4e5f60")).toBe(false);
  });
});
