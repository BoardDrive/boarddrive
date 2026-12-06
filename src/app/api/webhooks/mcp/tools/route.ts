import { NextRequest, NextResponse, connection } from "next/server";
import { getMcpConfig, serviceAuthorized } from "@/lib/mcp/config";
import { resolveMcpToken, type McpCaller } from "@/lib/mcp/tokens";
import { McpToolError, mcpToolsFor, runMcpTool } from "@/lib/mcp/tools";
import { publicOrigin } from "@/ee";

/**
 * The MCP connector's app half. services/mcp-server speaks MCP to the
 * chat assistant and relays here; it holds no district data and no database
 * credential.
 *
 * On every request, all required:
 *   Authorization: Bearer <mcpServerSecret>  — the request came through the service
 *   X-BoardDrive-Token: bdmcp_…              — the person it acts for (src/lib/mcp/tokens.ts)
 *   X-BoardDrive-District: <slug>            — the /d/{slug}/mcp URL it arrived on; a
 *                                              token works only at its own district's URL
 *
 *   GET  — who the token is, and the tool list
 *   POST { name, arguments } — run one tool
 *
 * 404 while the platform setting is off, so a disabled deployment does not
 * advertise the endpoint. A bad person-token is 401 so the service can tell
 * the assistant to reconnect; a tool refusal ("not found") is a 200 with
 * `isError`, which is how MCP expects a tool to say no.
 */

const TOKEN_HEADER = "x-boarddrive-token";
const DISTRICT_HEADER = "x-boarddrive-district";

async function authorize(
  request: NextRequest
): Promise<{ caller: McpCaller } | { response: NextResponse }> {
  const config = await getMcpConfig();
  if (!config) return { response: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  if (!serviceAuthorized(request, config.secret)) {
    return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  const caller = await resolveMcpToken(request.headers.get(TOKEN_HEADER));
  if (!caller || caller.tenantSlug !== request.headers.get(DISTRICT_HEADER)) {
    return { response: NextResponse.json({ error: "Invalid or revoked token" }, { status: 401 }) };
  }
  return { caller };
}

export async function GET(request: NextRequest) {
  // Was `dynamic = "force-dynamic"`. Cache Components rejects that config, and
  // without it the build would run this handler's queries while prerendering.
  await connection();
  const auth = await authorize(request);
  if ("response" in auth) return auth.response;
  return NextResponse.json({
    user: { name: auth.caller.user.name, role: auth.caller.user.role, district: auth.caller.tenantSlug },
    tools: await mcpToolsFor(auth.caller),
  });
}

export async function POST(request: NextRequest) {
  const auth = await authorize(request);
  if ("response" in auth) return auth.response;

  let body: { name?: unknown; arguments?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (typeof body.name !== "string" || body.name.length > 64) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  const args =
    body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)
      ? (body.arguments as Record<string, unknown>)
      : {};

  try {
    const output = await runMcpTool(auth.caller, body.name, args, { origin: publicOrigin(request) });
    return NextResponse.json({ output });
  } catch (err) {
    if (err instanceof McpToolError) {
      return NextResponse.json({ isError: true, message: err.message });
    }
    // Includes a redaction failure: nothing is sent when redaction cannot run.
    console.error(`[/api/webhooks/mcp/tools] ${body.name} failed:`, err);
    return NextResponse.json({ error: "Tool failed" }, { status: 500 });
  }
}
