/**
 * A socket that connects and never says anything must not hold a call slot
 * (and the app's /capacity answer) indefinitely.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer } from "ws";
import { Call } from "./call";

const listen = (server: http.Server) =>
  new Promise<number>((resolve) => server.listen(0, () => resolve((server.address() as AddressInfo).port)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function bridge(t: import("node:test").TestContext, startTimeoutMs: number, maxPayload?: number) {
  const ended: string[] = [];
  const http_ = http.createServer();
  const wss = new WebSocketServer({ server: http_, ...(maxPayload ? { maxPayload } : {}) });
  const port = await listen(http_);
  const calls: Call[] = [];
  wss.on("connection", (socket) => {
    calls.push(
      new Call(socket, {
        app: { appUrl: "http://127.0.0.1:1", secret: "s" },
        audioMode: "pcmu",
        onEnd: () => ended.push("ended"),
        greeting: null,
        startTimeoutMs,
      })
    );
  });
  t.after(() => {
    for (const c of calls) c.end("test over");
    wss.close();
    http_.close();
  });
  return { port, ended };
}

test("a socket that never sends start is dropped and frees its slot", async (t) => {
  const { port, ended } = await bridge(t, 100);
  const client = new WebSocket(`ws://127.0.0.1:${port}`);
  const closed = new Promise<void>((r) => client.on("close", () => r()));
  await new Promise((r) => client.on("open", r));
  await closed;
  assert.deepEqual(ended, ["ended"]);
});

test("a socket that sends start in time is not dropped by the timer", async (t) => {
  const { port, ended } = await bridge(t, 150);
  const client = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise((r) => client.on("open", r));
  // No token, so the call ends itself straight away for that reason — but not "no start message".
  client.send(JSON.stringify({ event: "start", start: { streamSid: "MZ", customParameters: {} } }));
  await sleep(300);
  assert.equal(ended.length, 1); // ended once, by the no-token path, not twice by the timer
  client.close();
});

test("an oversized frame closes the socket instead of being buffered", async (t) => {
  const { port, ended } = await bridge(t, 5_000, 64 * 1024);
  const client = new WebSocket(`ws://127.0.0.1:${port}`);
  const code = new Promise<number>((r) => client.on("close", (c) => r(c)));
  await new Promise((r) => client.on("open", r));
  client.send("x".repeat(200 * 1024));
  assert.equal(await code, 1009); // "message too big"
  await sleep(50);
  assert.deepEqual(ended, ["ended"]);
});
