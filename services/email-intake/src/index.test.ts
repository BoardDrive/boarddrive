import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import worker, { type Env, type InboundMessage } from "./index.ts";
import { MAX_RAW_BYTES } from "./payload.ts";
import { verifyWebhookSignature } from "../../../src/lib/agenda-intake/signature.ts";

const RAW = readFileSync(new URL("../fixtures/superintendent.eml", import.meta.url));
const SECRET = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`;
const ENV: Env = { INTAKE_URL: "https://app.example.org/api/inbound/email", WEBHOOK_SECRET: SECRET };

function message(overrides: Partial<InboundMessage> = {}) {
  const rejections: string[] = [];
  const msg: InboundMessage = {
    from: "supt@lincolnhs.example",
    to: "agenda+lhs.0123456789abcdef0123456789abcdef@in.boarddrive.example",
    raw: new Blob([RAW]).stream(),
    rawSize: RAW.length,
    setReject: (reason) => rejections.push(reason),
    ...overrides,
  };
  return { msg, rejections };
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Call {
  url: string;
  init: RequestInit;
}
function stubFetch(respond: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond();
  }) as typeof fetch;
  return calls;
}

describe("email handler", () => {
  it("posts a body the app's verifier accepts, and does not reject", async () => {
    const calls = stubFetch(() => new Response('{"status":"created"}'));
    const { msg, rejections } = message();
    await worker.email(msg, ENV);

    assert.equal(rejections.length, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, ENV.INTAKE_URL);

    const sent = calls[0].init;
    const headers = new Headers(sent.headers);
    assert.deepEqual(verifyWebhookSignature(SECRET, headers, sent.body as string), { ok: true });
    const body = JSON.parse(sent.body as string);
    assert.equal(body.type, "email.received");
    assert.equal(body.data.to[0], msg.to);
  });

  it("rejects, so the sender is bounced, when the app answers with an error", async () => {
    stubFetch(() => new Response("nope", { status: 401 }));
    const { msg, rejections } = message();
    await worker.email(msg, ENV);
    assert.equal(rejections.length, 1);
  });

  it("logs who refused a delivery, without echoing anything from the request", async () => {
    stubFetch(
      () =>
        new Response("<html>\n  Vercel Security   Checkpoint </html>", {
          status: 429,
          headers: { server: "Vercel", "x-vercel-mitigated": "challenge", "x-vercel-id": "cle1::abc" },
        })
    );
    const logged: string[] = [];
    const realError = console.error;
    console.error = (...args: unknown[]) => void logged.push(args.join(" "));
    try {
      const { msg, rejections } = message();
      await worker.email(msg, ENV);
      assert.equal(rejections.length, 1);
    } finally {
      console.error = realError;
    }
    const line = logged.join("\n");
    assert.match(line, /app answered 429/);
    assert.match(line, /server=Vercel/);
    assert.match(line, /x-vercel-mitigated=challenge/);
    assert.match(line, /Vercel Security Checkpoint/);
    // One line, and none of what was sent.
    assert.doesNotMatch(line, /\n/);
    assert.ok(!line.includes(SECRET));
    assert.ok(!line.includes("whsec_"));
    assert.ok(!line.includes("webhook-signature"));
  });

  it("identifies itself to the app", async () => {
    const calls = stubFetch(() => new Response('{"status":"created"}'));
    const { msg } = message();
    await worker.email(msg, ENV);
    assert.equal(new Headers(calls[0].init.headers).get("user-agent"), "boarddrive-email-intake");
  });

  it("rejects when the app cannot be reached", async () => {
    stubFetch(() => {
      throw new Error("connect ETIMEDOUT");
    });
    const { msg, rejections } = message();
    await worker.email(msg, ENV);
    assert.equal(rejections.length, 1);
  });

  it("does not reject when the app accepts and drops the message", async () => {
    stubFetch(() => new Response('{"status":"ignored","reason":"bad_token"}'));
    const { msg, rejections } = message();
    await worker.email(msg, ENV);
    assert.equal(rejections.length, 0);
  });

  it("refuses an oversized message without parsing it or calling the app", async () => {
    const calls = stubFetch(() => new Response("{}"));
    const { msg, rejections } = message({ rawSize: MAX_RAW_BYTES + 1 });
    await worker.email(msg, ENV);
    assert.equal(calls.length, 0);
    assert.equal(rejections.length, 1);
  });

  it("rejects, and posts nothing, when the Worker is not configured", async () => {
    const calls = stubFetch(() => new Response("{}"));
    const { msg, rejections } = message();
    await worker.email(msg, { INTAKE_URL: "", WEBHOOK_SECRET: "" });
    assert.equal(calls.length, 0);
    assert.equal(rejections.length, 1);
  });
});
