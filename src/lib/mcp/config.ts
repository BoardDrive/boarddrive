/**
 * Deployment-wide configuration for the MCP connector (services/mcp-server).
 *
 * Three platform settings, written on /platform/settings/services:
 *
 *   mcpServerEnabled — "true" turns the connector on for every district this
 *                      deployment serves. Anything else is off: the webhook
 *                      routes answer 404 and nobody can mint a token.
 *   mcpServerUrl     — the service's public https:// origin, shown to people
 *                      so they can paste `<url>/mcp` into Grok.
 *   mcpServerSecret  — shared with the service as MCP_SERVER_SECRET. It proves
 *                      a request came through the service; a user's own
 *                      token, checked separately, proves who it is for.
 *
 * Fails closed: an unreadable settings row, a missing secret or a non-https
 * URL all read as "off".
 */
import crypto from "node:crypto";
import { getPlatformSettings } from "@/lib/settings";

interface McpConfig {
  /** Public origin of the service, e.g. https://mcp.example.com. */
  url: string;
  secret: string;
}

export async function getMcpConfig(): Promise<McpConfig | null> {
  let values: Record<string, string | null | undefined>;
  try {
    values = await getPlatformSettings(["mcpServerEnabled", "mcpServerUrl", "mcpServerSecret"]);
  } catch (err) {
    console.error("[mcp] settings read failed, treating as off:", err);
    return null;
  }
  if (values.mcpServerEnabled !== "true") return null;
  const secret = values.mcpServerSecret;
  if (!secret) return null;
  const url = normalizeServerUrl(values.mcpServerUrl);
  if (!url) return null;
  return { url, secret };
}

/** The https:// origin of a configured URL, or null. http is allowed for localhost only. */
export function normalizeServerUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) return null;
  return parsed.origin;
}

/** Constant-time check of the service's `Authorization: Bearer <secret>`. */
export function serviceAuthorized(request: Request, secret: string): boolean {
  const header = request.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!presented) return false;
  const a = crypto.createHash("sha256").update(presented).digest();
  const b = crypto.createHash("sha256").update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}
