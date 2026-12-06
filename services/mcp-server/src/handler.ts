import type { IncomingMessage, ServerResponse } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { UnauthorizedError, type AppClient, type ToolDefinition } from "./app-client.js";
import { bearerToken, tokenKey } from "./token.js";

const MAX_BODY_BYTES = 256 * 1024;
const TOOL_LIST_TTL_MS = 60_000;
const SCOPE = "agendas";

interface Deps {
  client: AppClient;
  limiter: { allow(key: string): boolean };
  version: string;
  /** This service's own public origin: the OAuth issuer and the host of every /d/{slug}/mcp URL. */
  publicUrl: string;
  /** The BoardDrive app's origin, where sign-in, consent and tokens are handled. */
  appUrl: string;
}

const INSTRUCTIONS =
  "School board agendas for one district from BoardDrive, limited to their public parts. " +
  "Start with list_meetings, then get_agenda for a meeting and get_agenda_item for detail, " +
  "or search_agenda_items to find items by title. Every meeting has a status: a DRAFT or REVIEW " +
  "agenda is not final and not yet public, so say so when you use it. Closed session, private " +
  "items and attachments, and board-only notes are never available. " +
  "Published agendas are shown exactly as the public sees them. In a DRAFT or REVIEW agenda, " +
  "text in [brackets] was redacted to protect personal information; do not guess what it was. " +
  "If the person wants to talk a meeting through, or needs detail this connector does not share, " +
  "offer call_me_about_meeting when it is listed: BoardDrive's voice assistant phones them at the " +
  "number saved on their account. Nothing said on the call comes back here.";

/** /d/{slug}/mcp — one MCP endpoint per district, so sign-in knows which district's door to open. */
const MCP_PATH = /^\/d\/([a-z0-9][a-z0-9-]{0,99})\/mcp\/?$/;
const PROTECTED_RESOURCE_PATH = /^\/\.well-known\/oauth-protected-resource\/d\/([a-z0-9][a-z0-9-]{0,99})\/mcp\/?$/;
const AUTH_SERVER_PATHS = new Set([
  "/.well-known/oauth-authorization-server",
  "/.well-known/openid-configuration",
]);

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...extra });
  res.end(JSON.stringify(body));
}

function rpcError(res: ServerResponse, status: number, code: number, message: string, extra: Record<string, string> = {}) {
  sendJson(res, status, { jsonrpc: "2.0", error: { code, message }, id: null }, extra);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error("body too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function corsHeaders(): Record<string, string> {
  // Bearer-authenticated, no cookies, so a permissive origin grants nothing a
  // server-side client does not already have.
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version",
    "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
  };
}

export function createHandler(deps: Deps) {
  const toolCache = new Map<string, { tools: ToolDefinition[]; at: number }>();

  const resourceUrl = (district: string) => `${deps.publicUrl}/d/${district}/mcp`;
  const resourceMetadataUrl = (district: string) =>
    `${deps.publicUrl}/.well-known/oauth-protected-resource/d/${district}/mcp`;

  /** The 401 challenge that tells a chat assistant where to sign the person in (RFC 9728). */
  function challenge(district: string, tokenGiven: boolean): Record<string, string> {
    const parts = [`Bearer realm="BoardDrive"`, `resource_metadata="${resourceMetadataUrl(district)}"`, `scope="${SCOPE}"`];
    if (tokenGiven) parts.push(`error="invalid_token"`);
    return { "WWW-Authenticate": parts.join(", ") };
  }

  function authorizationServerMetadata() {
    return {
      issuer: deps.publicUrl,
      authorization_endpoint: `${deps.appUrl}/api/oauth/authorize`,
      token_endpoint: `${deps.appUrl}/api/oauth/token`,
      registration_endpoint: `${deps.appUrl}/api/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [SCOPE],
      authorization_response_iss_parameter_supported: true,
    };
  }

  async function toolsFor(token: string, district: string): Promise<ToolDefinition[]> {
    const key = `${district}:${tokenKey(token)}`;
    const hit = toolCache.get(key);
    if (hit && Date.now() - hit.at < TOOL_LIST_TTL_MS) return hit.tools;
    const tools = await deps.client.listTools(token, district);
    toolCache.set(key, { tools, at: Date.now() });
    if (toolCache.size > 5_000) toolCache.clear();
    return tools;
  }

  function buildServer(token: string, district: string): Server {
    const server = new Server(
      { name: "boarddrive-agenda", version: deps.version },
      { capabilities: { tools: {} }, instructions: INSTRUCTIONS }
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: await toolsFor(token, district),
    }));

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;
      const key = tokenKey(token);
      if (!deps.limiter.allow(key)) {
        return {
          isError: true,
          content: [{ type: "text", text: "Too many BoardDrive requests in the last minute. Wait a moment and try again." }],
        };
      }
      let result;
      try {
        result = await deps.client.callTool(token, district, name, args ?? {});
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          toolCache.delete(`${district}:${key}`);
          return {
            isError: true,
            content: [{ type: "text", text: "This BoardDrive connection was removed or is no longer allowed. Reconnect it from your assistant's connector settings." }],
          };
        }
        throw err;
      }
      // Logs which tool ran, never its arguments or output.
      console.log(`[mcp] ${district} ${key.slice(0, 8)} ${name} ${result.ok ? "ok" : "refused"}`);
      if (!result.ok) return { isError: true, content: [{ type: "text", text: result.message }] };
      return { content: [{ type: "text", text: JSON.stringify(result.output, null, 2) }] };
    });

    return server;
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    for (const [k, v] of Object.entries(corsHeaders())) res.setHeader(k, v);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return void res.end();
    }

    if (url.pathname === "/health") return sendJson(res, 200, { ok: true });

    // OAuth discovery. Static: everything that decides anything is in the app.
    if (AUTH_SERVER_PATHS.has(url.pathname)) return sendJson(res, 200, authorizationServerMetadata());
    const resourceMatch = PROTECTED_RESOURCE_PATH.exec(url.pathname);
    if (resourceMatch) {
      return sendJson(res, 200, {
        resource: resourceUrl(resourceMatch[1]),
        authorization_servers: [deps.publicUrl],
        scopes_supported: [SCOPE],
        bearer_methods_supported: ["header"],
        resource_name: "BoardDrive agendas",
      });
    }

    const mcpMatch = MCP_PATH.exec(url.pathname);
    if (!mcpMatch) {
      return sendJson(res, 404, {
        error: "Not found. Use the server URL from Connect AI assistant in your BoardDrive account menu.",
      });
    }
    const district = mcpMatch[1];

    // Stateless: no server-initiated stream and no session to delete.
    if (req.method !== "POST") {
      return rpcError(res, 405, -32000, "Method not allowed", { Allow: "POST, OPTIONS" });
    }

    const rawAuth = req.headers.authorization;
    const token = bearerToken(rawAuth);
    if (!token) {
      return rpcError(res, 401, -32001, "Sign in to BoardDrive to use this connector", challenge(district, !!rawAuth));
    }

    let body: unknown;
    try {
      body = await readJson(req);
    } catch {
      return rpcError(res, 400, -32700, "Parse error");
    }

    // Checks the token before any MCP handling, so an expired or removed one
    // is a real 401 — which is what makes the assistant refresh or reconnect —
    // rather than a JSON-RPC error inside a 200. Cached for a minute.
    try {
      await toolsFor(token, district);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        return rpcError(res, 401, -32001, "BoardDrive token is invalid, expired or was removed", challenge(district, true));
      }
      console.error("[mcp] app unreachable:", err instanceof Error ? err.message : err);
      return rpcError(res, 502, -32603, "BoardDrive is unreachable");
    }

    // One server and transport per request (the SDK's stateless mode): the
    // token is bound into the handlers, so nothing about one person can leak
    // into another's request.
    const server = buildServer(token, district);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      if (res.headersSent) return;
      console.error("[mcp] request failed:", err instanceof Error ? err.message : err);
      return rpcError(res, 500, -32603, "Internal error");
    }
  };
}
