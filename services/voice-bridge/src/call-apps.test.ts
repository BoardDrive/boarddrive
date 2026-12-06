/**
 * Which app deployment a call fetches its session from: the one that placed it
 * if it is on the allowlist, otherwise the default.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer } from "ws";
import { Call } from "./call";
import { parseAllowedOrigins } from "./app-origins";

const listen = (server: http.Server) =>
  new Promise<number>((resolve) => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fakeApp(hits: string[], label: string) {
  return http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      hits.push(`${label}${req.url}`);
      res.statusCode = 404; // refuse: this test only cares who was asked
      res.end("{}");
    });
  });
}

async function run(t: import("node:test").TestContext, appParam: string | undefined) {
  const hits: string[] = [];
  const defaultApp = fakeApp(hits, "default");
  const otherApp = fakeApp(hits, "other");
  const defaultPort = await listen(defaultApp);
  const otherPort = await listen(otherApp);
  const defaultUrl = `http://127.0.0.1:${defaultPort}`;
  const otherUrl = `http://127.0.0.1:${otherPort}`;

  const bridgeHttp = http.createServer();
  const bridgeWss = new WebSocketServer({ server: bridgeHttp });
  const bridgePort = await listen(bridgeHttp);
  let call: Call | null = null;
  bridgeWss.on("connection", (socket) => {
    call = new Call(socket, {
      app: { appUrl: defaultUrl, secret: "s" },
      allowedAppOrigins: parseAllowedOrigins(defaultUrl, otherUrl),
      audioMode: "pcmu",
      onEnd: () => {},
      greeting: null,
    });
  });
  const twilio = new WebSocket(`ws://127.0.0.1:${bridgePort}`);
  t.after(() => {
    (call as Call | null)?.end("test over");
    twilio.close();
    bridgeWss.close();
    for (const s of [defaultApp, otherApp, bridgeHttp]) s.close();
  });
  await new Promise((r) => twilio.on("open", r));
  const customParameters: Record<string, string> = { token: "tok" };
  if (appParam === "OTHER") customParameters.app = otherUrl;
  else if (appParam) customParameters.app = appParam;
  twilio.send(JSON.stringify({ event: "start", start: { streamSid: "MZ", customParameters } }));
  await sleep(300);
  return hits;
}

test("a call that names an allowlisted app fetches its session from that app", async (t) => {
  assert.deepEqual(await run(t, "OTHER"), ["other/api/webhooks/voice/session"]);
});

test("a call that names nothing uses the default app", async (t) => {
  assert.deepEqual(await run(t, undefined), ["default/api/webhooks/voice/session"]);
});

test("a call that names an app off the allowlist never sends it the secret", async (t) => {
  assert.deepEqual(await run(t, "https://attacker.example"), ["default/api/webhooks/voice/session"]);
});
