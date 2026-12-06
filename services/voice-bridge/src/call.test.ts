/**
 * End-to-end through the bridge with the three outside parties faked: the app
 * (session + tools routes), the Gateway realtime socket, and Twilio's Media
 * Stream. Exercises the order of operations the real services depend on.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer } from "ws";
import { Call } from "./call";

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
}

function waitFor<T>(check: () => T | undefined, ms = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const value = check();
      if (value !== undefined) return resolve(value);
      if (Date.now() - started > ms) return reject(new Error("timed out"));
      setTimeout(tick, 10);
    };
    tick();
  });
}

test("a call runs session → greeting → audio → tool → end_call → hangup", async () => {
  const gatewayReceived: Record<string, unknown>[] = [];
  const appCalls: { path: string; body: Record<string, unknown>; auth: string | undefined }[] = [];

  // Fake Gateway realtime socket.
  const gatewayHttp = http.createServer();
  const gatewayWss = new WebSocketServer({ server: gatewayHttp });
  const gatewayPort = await listen(gatewayHttp);
  let gatewaySocket: WebSocket | null = null;
  let gatewayProtocols: string | undefined;
  gatewayWss.on("connection", (ws, req) => {
    gatewaySocket = ws;
    gatewayProtocols = req.headers["sec-websocket-protocol"];
    ws.on("message", (data) => gatewayReceived.push(JSON.parse(data.toString())));
  });

  // Fake app.
  const app = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      appCalls.push({ path: req.url ?? "", body: JSON.parse(raw), auth: req.headers.authorization });
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/webhooks/voice/session") {
        res.end(
          JSON.stringify({
            gateway: { url: `ws://127.0.0.1:${gatewayPort}`, token: "vcst_test", model: "test/model" },
            session: { instructions: "RULES", tools: [], providerOptions: { gateway: { zeroDataRetention: true } } },
            wrapUpInstructions: "wrap up",
            wrapUpAfterSeconds: 600,
            hangUpAfterSeconds: 900,
            endCallTool: "end_call",
          })
        );
      } else {
        res.end(JSON.stringify({ output: '{"item":"3-A"}' }));
      }
    });
  });
  const appPort = await listen(app);

  // The bridge's Twilio-facing socket, and a fake Twilio client on it.
  const bridgeHttp = http.createServer();
  const bridgeWss = new WebSocketServer({ server: bridgeHttp });
  const bridgePort = await listen(bridgeHttp);
  let ended = false;
  bridgeWss.on("connection", (socket) => {
    new Call(socket, {
      app: { appUrl: `http://127.0.0.1:${appPort}`, secret: "s3cret" },
      audioMode: "pcmu",
      onEnd: () => {
        ended = true;
      },
    });
  });
  const twilio = new WebSocket(`ws://127.0.0.1:${bridgePort}`);
  const twilioReceived: Record<string, unknown>[] = [];
  let twilioClosed = false;
  twilio.on("message", (data) => twilioReceived.push(JSON.parse(data.toString())));
  twilio.on("close", () => (twilioClosed = true));
  await new Promise((r) => twilio.on("open", r));

  twilio.send(JSON.stringify({ event: "start", start: { streamSid: "MZ1", customParameters: { token: "tok" } } }));

  // 1. Session fetched with the bridge secret and the call token.
  const sessionCall = await waitFor(() => appCalls.find((c) => c.path === "/api/webhooks/voice/session"));
  assert.equal(sessionCall.auth, "Bearer s3cret");
  assert.deepEqual(sessionCall.body, { token: "tok" });

  // 2. Gateway opened with the minted token as a subprotocol, config sent first.
  await waitFor(() => gatewaySocket ?? undefined);
  assert.match(gatewayProtocols ?? "", /ai-gateway-auth\.vcst_test/);
  const update = await waitFor(() => gatewayReceived[0]);
  assert.equal(update.type, "session-update");
  const config = update.config as Record<string, unknown>;
  assert.equal(config.instructions, "RULES");
  assert.deepEqual(config.inputAudioFormat, { type: "audio/pcmu", rate: 8000 });

  // 3. The model is asked to open straight after the config, without waiting
  //    for an acknowledgement, and with no per-response instructions that
  //    would override the session rules.
  const create = await waitFor(() => gatewayReceived[1]);
  assert.equal(create.type, "response-create");
  assert.equal("options" in create, false);
  gatewaySocket!.send(JSON.stringify({ type: "session-updated" }));

  // 4. Caller audio flows to the Gateway; model audio flows to Twilio.
  twilio.send(JSON.stringify({ event: "media", media: { payload: "//8=" } }));
  const appended = await waitFor(() => gatewayReceived.find((e) => e.type === "input-audio-append"));
  assert.equal(appended.audio, "//8=");
  gatewaySocket!.send(JSON.stringify({ type: "response-created", responseId: "r1" }));
  gatewaySocket!.send(JSON.stringify({ type: "audio-delta", responseId: "r1", itemId: "i1", delta: "AAAA" }));
  const media = await waitFor(() =>
    twilioReceived.find((m) => m.event === "media" && (m.media as { payload: string }).payload === "AAAA")
  );
  assert.deepEqual(media, { event: "media", media: { payload: "AAAA" }, streamSid: "MZ1" });
  // While the agent was starting up the caller got the soft pulse, not silence.
  assert.ok(twilioReceived.indexOf(media) > 0, "a pulse should play before the agent's first audio");
  gatewaySocket!.send(JSON.stringify({ type: "response-done", responseId: "r1" }));

  // 5. A tool call is relayed to the app and its output fed back.
  gatewaySocket!.send(
    JSON.stringify({
      type: "function-call-arguments-done",
      responseId: "r2",
      itemId: "f1",
      callId: "call_1",
      name: "get_agenda_item",
      arguments: '{"item":"3a"}',
    })
  );
  const toolCall = await waitFor(() => appCalls.find((c) => c.path === "/api/webhooks/voice/tools"));
  assert.deepEqual(toolCall.body, { token: "tok", name: "get_agenda_item", arguments: '{"item":"3a"}' });
  const output = await waitFor(() => gatewayReceived.find((e) => e.type === "conversation-item-create"));
  assert.deepEqual(output.item, {
    type: "function-call-output",
    callId: "call_1",
    name: "get_agenda_item",
    output: '{"item":"3-A"}',
  });

  // 6. end_call, inside the reply the tool output asked for: the bridge marks
  //    the audio queue once that reply is done, and hangs up when Twilio
  //    reports the goodbye has played.
  await waitFor(() => (gatewayReceived.filter((e) => e.type === "response-create").length === 2 ? true : undefined));
  gatewaySocket!.send(JSON.stringify({ type: "response-created", responseId: "r3" }));
  gatewaySocket!.send(
    JSON.stringify({
      type: "function-call-arguments-done",
      responseId: "r3",
      itemId: "f2",
      callId: "call_2",
      name: "end_call",
      arguments: "{}",
    })
  );
  gatewaySocket!.send(JSON.stringify({ type: "response-done", responseId: "r3" }));
  const mark = await waitFor(() => twilioReceived.find((m) => m.event === "mark" && (m.mark as { name: string }).name === "hangup"));
  assert.ok(mark);
  twilio.send(JSON.stringify({ event: "mark", mark: { name: "hangup" } }));
  await waitFor(() => (ended && twilioClosed ? true : undefined));
  assert.ok(gatewayReceived.some((e) => e.type === "session-close"));

  for (const s of [gatewayWss, bridgeWss]) s.close();
  for (const s of [gatewayHttp, app, bridgeHttp]) s.close();
});

test("several lookups in one turn get one reply, not one per result", async (t) => {
  const gatewayReceived: Record<string, unknown>[] = [];
  const gatewayHttp = http.createServer();
  const gatewayWss = new WebSocketServer({ server: gatewayHttp });
  const gatewayPort = await listen(gatewayHttp);
  let gatewaySocket: WebSocket | null = null;
  gatewayWss.on("connection", (ws) => {
    gatewaySocket = ws;
    ws.on("message", (data) => gatewayReceived.push(JSON.parse(data.toString())));
  });

  // The app answers the two lookups far apart, the way real round trips do.
  const toolDelays: Record<string, number> = { '{"item":"3a"}': 20, '{"item":"3b"}': 250 };
  const app = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw);
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/api/webhooks/voice/session") {
        res.end(
          JSON.stringify({
            gateway: { url: `ws://127.0.0.1:${gatewayPort}`, token: "vcst_test", model: "test/model" },
            session: { instructions: "RULES", tools: [] },
            wrapUpInstructions: "wrap up",
            wrapUpAfterSeconds: 600,
            hangUpAfterSeconds: 900,
            endCallTool: "end_call",
          })
        );
      } else {
        setTimeout(() => res.end(JSON.stringify({ output: body.arguments })), toolDelays[body.arguments] ?? 0);
      }
    });
  });
  const appPort = await listen(app);

  const bridgeHttp = http.createServer();
  const bridgeWss = new WebSocketServer({ server: bridgeHttp });
  const bridgePort = await listen(bridgeHttp);
  let call: Call | null = null;
  bridgeWss.on("connection", (socket) => {
    call = new Call(socket, {
      app: { appUrl: `http://127.0.0.1:${appPort}`, secret: "s3cret" },
      audioMode: "pcmu",
      onEnd: () => {},
    });
  });
  const twilio = new WebSocket(`ws://127.0.0.1:${bridgePort}`);
  // Cleanup runs on failure too, so a wrong count fails fast instead of hanging.
  t.after(() => {
    (call as Call | null)?.end("test over");
    twilio.close();
    for (const s of [gatewayWss, bridgeWss]) s.close();
    for (const s of [gatewayHttp, app, bridgeHttp]) s.close();
  });
  await new Promise((r) => twilio.on("open", r));
  twilio.send(JSON.stringify({ event: "start", start: { streamSid: "MZ2", customParameters: { token: "tok" } } }));

  const creates = () => gatewayReceived.filter((e) => e.type === "response-create").length;
  await waitFor(() => (creates() === 1 ? true : undefined));
  const gw = await waitFor(() => gatewaySocket ?? undefined);
  gw.send(JSON.stringify({ type: "response-created", responseId: "r1" }));
  gw.send(JSON.stringify({ type: "response-done", responseId: "r1" }));

  // The model's next turn asks for two items at once, then ends.
  gw.send(JSON.stringify({ type: "response-created", responseId: "r2" }));
  for (const [id, args] of [["c1", '{"item":"3a"}'], ["c2", '{"item":"3b"}']]) {
    gw.send(JSON.stringify({ type: "function-call-arguments-done", callId: id, name: "get_agenda_item", arguments: args }));
  }
  gw.send(JSON.stringify({ type: "response-done", responseId: "r2" }));

  // Both outputs go back, and only then is a reply asked for — once.
  await waitFor(() =>
    gatewayReceived.filter((e) => e.type === "conversation-item-create").length === 2 ? true : undefined
  );
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(creates(), 2);
  const lastOutput = gatewayReceived.map((e) => e.type).lastIndexOf("conversation-item-create");
  const lastCreate = gatewayReceived.map((e) => e.type).lastIndexOf("response-create");
  assert.ok(lastCreate > lastOutput, "reply requested after every lookup was back");

  // A follow-up asked for before the Gateway acknowledges the first is held,
  // not sent as a second overlapping reply.
  gw.send(JSON.stringify({ type: "function-call-arguments-done", callId: "c3", name: "get_agenda_item", arguments: "{}" }));
  await waitFor(() =>
    gatewayReceived.filter((e) => e.type === "conversation-item-create").length === 3 ? true : undefined
  );
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(creates(), 2);
  gw.send(JSON.stringify({ type: "response-created", responseId: "r3" }));
  gw.send(JSON.stringify({ type: "response-done", responseId: "r3" }));
  await waitFor(() => (creates() === 3 ? true : undefined));
});

import { isTwilioMessage } from "./call";

test("isTwilioMessage rejects malformed frames instead of letting them throw", () => {
  for (const bad of [null, 5, "x", {}, { event: "start" }, { event: "start", start: {} }, { event: "media" }, { event: "mark", mark: {} }, { event: "other" }]) {
    assert.equal(isTwilioMessage(bad), false);
  }
  assert.equal(isTwilioMessage({ event: "start", start: { streamSid: "MZ1" } }), true);
  assert.equal(isTwilioMessage({ event: "media", media: { payload: "AA==" } }), true);
  assert.equal(isTwilioMessage({ event: "stop" }), true);
});
