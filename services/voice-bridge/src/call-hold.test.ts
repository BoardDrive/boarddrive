/**
 * The hold sound through a whole Call: what the caller hears (via a fake Twilio)
 * while the agent starts up, thinks, and speaks.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer } from "ws";
import { Call } from "./call";
import { PULSE, PULSE_QUIET_MS } from "./hold-sound";

const listen = (server: http.Server) =>
  new Promise<number>((resolve) => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const GREETING = Buffer.alloc(3_200, 0xff); // 400ms of silence-valued μ-law
const PULSE_B64 = PULSE.toString("base64");
const GREETING_B64 = GREETING.toString("base64");

async function setup(
  t: import("node:test").TestContext,
  greeting: Buffer | null,
  toolDelayMs = 0,
  greetingNote?: string
) {
  const gatewayReceived: Record<string, unknown>[] = [];
  const gatewayHttp = http.createServer();
  const gatewayWss = new WebSocketServer({ server: gatewayHttp });
  const gatewayPort = await listen(gatewayHttp);
  let gw: WebSocket | null = null;
  gatewayWss.on("connection", (ws) => {
    gw = ws;
    ws.on("message", (d) => gatewayReceived.push(JSON.parse(d.toString())));
  });
  const app = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.url?.endsWith("/tools")) return void setTimeout(() => res.end(JSON.stringify({ output: "{}" })), toolDelayMs);
      res.end(
        JSON.stringify({
          gateway: { url: `ws://127.0.0.1:${gatewayPort}`, token: "t", model: "m" },
          session: { instructions: "RULES", tools: [] },
          wrapUpInstructions: "wrap up",
          wrapUpAfterSeconds: 600,
          hangUpAfterSeconds: 900,
          endCallTool: "end_call",
          ...(greetingNote ? { greetingNote } : {}),
        })
      );
    });
  });
  const appPort = await listen(app);
  const bridgeHttp = http.createServer();
  const bridgeWss = new WebSocketServer({ server: bridgeHttp });
  const bridgePort = await listen(bridgeHttp);
  let call: Call | null = null;
  bridgeWss.on("connection", (socket) => {
    call = new Call(socket, {
      app: { appUrl: `http://127.0.0.1:${appPort}`, secret: "s" },
      audioMode: "pcmu",
      onEnd: () => {},
      greeting,
    });
  });
  const twilio = new WebSocket(`ws://127.0.0.1:${bridgePort}`);
  const heard: { at: number; event: string; payload?: string }[] = [];
  twilio.on("message", (d) => {
    const m = JSON.parse(d.toString());
    heard.push({ at: Date.now(), event: m.event, payload: m.media?.payload });
  });
  t.after(() => {
    (call as Call | null)?.end("test over");
    twilio.close();
    for (const s of [gatewayWss, bridgeWss]) s.close();
    for (const s of [gatewayHttp, app, bridgeHttp]) s.close();
  });
  await new Promise((r) => twilio.on("open", r));
  twilio.send(JSON.stringify({ event: "start", start: { streamSid: "MZ", customParameters: { token: "tok" } } }));
  const model = async () => {
    for (let i = 0; i < 300 && !gw; i++) await sleep(10);
    return gw!;
  };
  const pulses = () => heard.filter((h) => h.payload === PULSE_B64).length;
  return { twilio, heard, gatewayReceived, model, pulses };
}

test("the caller hears the recorded line first, then the agent after it, and the agent is told it was played", async (t) => {
  const { heard, gatewayReceived, model } = await setup(t, GREETING);
  const gw = await model();
  await sleep(50);
  assert.equal(heard[0].payload, GREETING_B64, "recorded line plays the moment the stream starts");
  const update = gatewayReceived.find((e) => e.type === "session-update")!;
  assert.match((update.config as { instructions: string }).instructions, /recorded voice has already said hello/);

  gw.send(JSON.stringify({ type: "response-created", responseId: "r1" }));
  gw.send(JSON.stringify({ type: "audio-delta", itemId: "i1", delta: "AAAA" }));
  await sleep(50);
  assert.ok(!heard.some((h) => h.event === "clear"), "the recorded line is not cut off by the agent's first word");
  assert.ok(heard.findIndex((h) => h.payload === "AAAA") > 0);
});

test("the app's own greeting note replaces the briefing note", async (t) => {
  const { gatewayReceived, model } = await setup(t, GREETING, 0, "OPEN WITH THEIR NAME");
  await model();
  await sleep(50);
  const update = gatewayReceived.find((e) => e.type === "session-update")!;
  const instructions = (update.config as { instructions: string }).instructions;
  assert.equal(instructions, "RULES\n\nOPEN WITH THEIR NAME");
});

test("without a recording there is no greeting note and the pulse still plays", async (t) => {
  const { gatewayReceived, model, pulses } = await setup(t, null);
  await model();
  await sleep(100);
  const update = gatewayReceived.find((e) => e.type === "session-update")!;
  assert.equal((update.config as { instructions: string }).instructions, "RULES");
  assert.ok(pulses() >= 1);
});

test("pulses while the agent thinks, goes quiet while it speaks and while the caller talks", async (t) => {
  const { heard, model, pulses } = await setup(t, null);
  const gw = await model();
  await sleep(50);
  // Start-up: the opening reply has not begun, so it pulses.
  assert.ok(pulses() >= 1);

  // The agent speaks: the pulse is cut and nothing plays over the speech.
  gw.send(JSON.stringify({ type: "response-created", responseId: "r1" }));
  gw.send(JSON.stringify({ type: "audio-delta", itemId: "i1", delta: Buffer.alloc(16_000, 0xff).toString("base64") })); // 2s
  gw.send(JSON.stringify({ type: "response-done", responseId: "r1" }));
  await sleep(1_500);
  const quietFrom = pulses();
  await sleep(600);
  assert.equal(pulses(), quietFrom, "no pulse while the agent speaks or while the ball is with the caller");

  // The caller talks, finishes, and the reply is slow: pulses start after the quiet beat.
  gw.send(JSON.stringify({ type: "speech-started" }));
  await sleep(PULSE_QUIET_MS + 700);
  assert.equal(pulses(), quietFrom, "no pulse while the caller is talking");
  gw.send(JSON.stringify({ type: "speech-stopped" }));
  await sleep(PULSE_QUIET_MS - 200);
  assert.equal(pulses(), quietFrom, "short beats between turns stay silent");
  await sleep(1_700);
  assert.ok(pulses() >= quietFrom + 2, "then pulses more often than every two seconds");

  // The reply starts: pulsing ends.
  gw.send(JSON.stringify({ type: "response-created", responseId: "r2" }));
  gw.send(JSON.stringify({ type: "audio-delta", itemId: "i2", delta: "AAAA" }));
  await sleep(50);
  const atReply = pulses();
  await sleep(1_500);
  assert.equal(pulses(), atReply);
  assert.ok(heard.some((h) => h.payload === "AAAA"));
});

test("pulses while a lookup is out, and stops once the reply begins", async (t) => {
  const { model, pulses } = await setup(t, null, 1_800);
  const gw = await model();
  gw.send(JSON.stringify({ type: "response-created", responseId: "r1" }));
  gw.send(JSON.stringify({ type: "audio-delta", itemId: "i1", delta: "AAAA" }));
  gw.send(JSON.stringify({ type: "response-done", responseId: "r1" }));
  await sleep(600);
  const idle = pulses();
  await sleep(600);
  assert.equal(pulses(), idle, "nothing pulses while the ball is with the caller");

  gw.send(JSON.stringify({ type: "function-call-arguments-done", callId: "c1", name: "get_agenda_item", arguments: "{}" }));
  await sleep(PULSE_QUIET_MS + 1_000);
  assert.ok(pulses() >= idle + 1, "a slow lookup is covered by the pulse");

  await sleep(900); // the lookup returns and a reply is requested
  gw.send(JSON.stringify({ type: "response-created", responseId: "r2" }));
  gw.send(JSON.stringify({ type: "audio-delta", itemId: "i2", delta: "AAAA" }));
  await sleep(50);
  const atReply = pulses();
  await sleep(1_500);
  assert.equal(pulses(), atReply);
});
