import { NextRequest } from "next/server";
import { getMcpConfig } from "@/lib/mcp/config";
import { exchangeAuthorizationCode, refreshAccessToken, verifyClientId } from "@/lib/mcp/oauth";
import { oauthError, oauthJson, oauthPreflight } from "@/lib/mcp/oauth-http";

/**
 * POST /api/oauth/token — the MCP connector's token endpoint.
 *
 *   grant_type=authorization_code  code + redirect_uri + code_verifier (PKCE)
 *   grant_type=refresh_token       refresh_token (rotated on every use)
 *
 * Public clients: the client id is checked by its signature and must match
 * the one the code or refresh token was issued to; a client secret, if a
 * client sends one anyway, is ignored. Form-encoded per RFC 6749, JSON
 * accepted too.
 */

export async function OPTIONS() {
  return oauthPreflight();
}

async function readParams(request: NextRequest): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  const out: Record<string, string> = {};
  if (type.includes("application/json")) {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    for (const [k, v] of Object.entries(body)) if (typeof v === "string") out[k] = v;
  } else {
    const form = new URLSearchParams(await request.text());
    for (const [k, v] of form) out[k] = v;
  }
  // client_secret_basic: the id may arrive in the Authorization header instead.
  const auth = request.headers.get("authorization") ?? "";
  if (!out.client_id && auth.startsWith("Basic ")) {
    const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
    const id = decoded.split(":")[0];
    if (id) out.client_id = decodeURIComponent(id);
  }
  return out;
}

export async function POST(request: NextRequest) {
  if (!(await getMcpConfig())) {
    return oauthError({ error: "invalid_request", error_description: "Not available" }, 404);
  }
  const params = await readParams(request);
  if (!verifyClientId(params.client_id)) {
    return oauthError({ error: "invalid_client", error_description: "Unknown client" }, 401);
  }

  try {
    const result =
      params.grant_type === "authorization_code"
        ? await exchangeAuthorizationCode({
            code: params.code,
            clientId: params.client_id,
            redirectUri: params.redirect_uri,
            codeVerifier: params.code_verifier,
          })
        : params.grant_type === "refresh_token"
          ? await refreshAccessToken({ refreshToken: params.refresh_token, clientId: params.client_id })
          : { error: "unsupported_grant_type", error_description: "Use authorization_code or refresh_token" };
    if ("error" in result) return oauthError(result);
    return oauthJson(result);
  } catch (err) {
    console.error("[/api/oauth/token] failed:", err);
    return oauthError({ error: "server_error", error_description: "Token request failed" }, 500);
  }
}
