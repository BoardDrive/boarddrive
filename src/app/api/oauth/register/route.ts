import { NextRequest } from "next/server";
import { getMcpConfig } from "@/lib/mcp/config";
import {
  OAUTH_SCOPE,
  allowedRedirectHosts,
  cleanClientName,
  redirectUriAllowed,
  signClientId,
} from "@/lib/mcp/oauth";
import { oauthError, oauthJson, oauthPreflight } from "@/lib/mcp/oauth-http";

/**
 * POST /api/oauth/register — dynamic client registration (RFC 7591) for the
 * MCP connector. Open to anyone, as the MCP spec expects, because it stores
 * nothing and grants nothing: the client id it returns is a signed record of
 * the name and redirect URIs, and a redirect URI is accepted only on an
 * allowed host (src/lib/mcp/oauth.ts). Public clients only — PKCE, no secret.
 */

const MAX_REDIRECT_URIS = 5;

export async function OPTIONS() {
  return oauthPreflight();
}

export async function POST(request: NextRequest) {
  if (!(await getMcpConfig())) {
    return oauthError({ error: "invalid_request", error_description: "Not available" }, 404);
  }
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return oauthError({ error: "invalid_client_metadata", error_description: "Body must be JSON" });
  }

  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS) {
    return oauthError({
      error: "invalid_redirect_uri",
      error_description: `Provide 1 to ${MAX_REDIRECT_URIS} redirect_uris`,
    });
  }
  const hosts = await allowedRedirectHosts();
  for (const uri of uris) {
    if (!redirectUriAllowed(uri, hosts)) {
      return oauthError({
        error: "invalid_redirect_uri",
        error_description: `Redirect URI not allowed: ${String(uri).slice(0, 200)}. This connector accepts https redirects to: ${hosts.join(", ")}`,
      });
    }
  }
  const grantTypes = Array.isArray(body.grant_types) ? body.grant_types : ["authorization_code"];
  if (!grantTypes.includes("authorization_code")) {
    return oauthError({ error: "invalid_client_metadata", error_description: "authorization_code grant is required" });
  }
  const responseTypes = Array.isArray(body.response_types) ? body.response_types : ["code"];
  if (!responseTypes.includes("code")) {
    return oauthError({ error: "invalid_client_metadata", error_description: "response_type code is required" });
  }

  const redirectUris = uris as string[];
  const name = cleanClientName(body.client_name, redirectUris[0]);
  return oauthJson(
    {
      client_id: signClientId({ name, redirectUris }),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: OAUTH_SCOPE,
    },
    201
  );
}
