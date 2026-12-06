import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createAppClient } from "./app-client.js";
import { createHandler } from "./handler.js";
import { createRateLimiter } from "./rate-limit.js";

const GOOD = `bdmcp_${"a".repeat(32)}_${"B".repeat(43)}`;
const REVOKED = `bdmcp_${"c".repeat(32)}_${"D".repeat(43)}`;
const SECRET = "service-secret";

const seen: { auth: string | null; token: string | null; district: string | null; body?: unknown }[] = [];

// Stands in for the app's /api/webhooks/mcp/tools.
const fakeApp: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  const entry = {
    auth: headers.get("authorization"),
    token: headers.get("x-boarddrive-token"),
    district: headers.get("x-boarddrive-district"),
    body: undefined as unknown,
  };
  seen.push(entry);
  assert.equal(String(input), "https://app.test/api/webhooks/mcp/tools");
  // The app's rule: the token's own district only.
  if (entry.auth !== `Bearer ${SECRET}` || entry.token !== GOOD || entry.district !== "board") {
    return new Response(JSON.stringify({ error: "Invalid or revoked token" }), { status: 401 });
  }
  if (!init?.method || init.method === "GET") {
    return Response.json({
      tools: [
        {
          name: "list_meetings",
          description: "List meetings",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
        },
      ],
    });
  }
  const body = JSON.parse(String(init.body)) as { name: string; arguments: unknown };
  entry.body = body;
  if (body.name === "get_agenda") return Response.json({ isError: true, message: "Meeting not found" });
  return Response.json({ output: { meetings: [{ id: "m1", title: "Regular Meeting" }] } });
};

const handler = createHandler({
  client: createAppClient({ appUrl: "https://app.test", secret: SECRET, fetch: fakeApp }),
  limiter: createRateLimiter(3),
  version: "test",
  publicUrl: "https://mcp.test",
  appUrl: "https://app.test",
});
const server = http.createServer((req, res) => void handler(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => server.close());

async function connect(token: string) {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/d/board/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    })
  );
  return client;
}

test("health needs no token", async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
});

test("no token is a 401 with a Bearer challenge", async () => {
  const res = await fetch(`${base}/d/board/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(res.status, 401);
  const challenge = res.headers.get("www-authenticate") ?? "";
  assert.match(challenge, /^Bearer/);
  // Tells the chat assistant where to start OAuth for THIS district.
  assert.match(challenge, /resource_metadata="https:\/\/mcp\.test\/\.well-known\/oauth-protected-resource\/d\/board\/mcp"/);
});

test("discovery points the assistant at the app's sign-in", async () => {
  const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/d/board/mcp`)).json();
  assert.deepEqual(prm.resource, "https://mcp.test/d/board/mcp");
  assert.deepEqual(prm.authorization_servers, ["https://mcp.test"]);

  const as = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
  assert.equal(as.issuer, "https://mcp.test");
  assert.equal(as.authorization_endpoint, "https://app.test/api/oauth/authorize");
  assert.equal(as.token_endpoint, "https://app.test/api/oauth/token");
  assert.equal(as.registration_endpoint, "https://app.test/api/oauth/register");
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
});

test("there is no district-less endpoint", async () => {
  const res = await fetch(`${base}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${GOOD}` } });
  assert.equal(res.status, 404);
});

test("a token used at another district's URL is refused", async () => {
  const res = await fetch(`${base}/d/elsewhere/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${GOOD}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(res.status, 401);
});

test("a token the app refuses is a 401", async () => {
  const res = await fetch(`${base}/d/board/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${REVOKED}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(res.status, 401);
});

test("lists the app's tools and relays a call with both credentials", async () => {
  const client = await connect(GOOD);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ["list_meetings"]);

  const result = await client.callTool({ name: "list_meetings", arguments: { when: "upcoming" } });
  assert.equal(result.isError, undefined);
  const text = (result.content as { type: string; text: string }[])[0].text;
  assert.deepEqual(JSON.parse(text), { meetings: [{ id: "m1", title: "Regular Meeting" }] });

  const call = seen.find((s) => (s.body as { name?: string } | undefined)?.name === "list_meetings");
  assert.ok(call);
  assert.equal(call.auth, `Bearer ${SECRET}`);
  assert.equal(call.token, GOOD);
  assert.equal(call.district, "board");
  assert.deepEqual(call.body, { name: "list_meetings", arguments: { when: "upcoming" } });
  await client.close();
});

test("an app refusal becomes an MCP tool error, not a protocol error", async () => {
  const client = await connect(GOOD);
  const result = await client.callTool({ name: "get_agenda", arguments: { meeting_id: "x" } });
  assert.equal(result.isError, true);
  assert.equal((result.content as { text: string }[])[0].text, "Meeting not found");
  await client.close();
});

test("calls past the per-token limit are refused without reaching the app", async () => {
  const client = await connect(GOOD);
  // Limit is 3 per minute; earlier tests already spent 2.
  await client.callTool({ name: "list_meetings", arguments: {} });
  const before = seen.length;
  const result = await client.callTool({ name: "list_meetings", arguments: {} });
  assert.equal(result.isError, true);
  assert.match((result.content as { text: string }[])[0].text, /Too many/);
  assert.equal(seen.length, before);
  await client.close();
});

test("GET /mcp is not offered (stateless)", async () => {
  const res = await fetch(`${base}/d/board/mcp`, { headers: { Authorization: `Bearer ${GOOD}` } });
  assert.equal(res.status, 405);
});
