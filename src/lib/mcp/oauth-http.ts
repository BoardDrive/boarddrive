/**
 * HTTP plumbing shared by the /api/oauth/* routes: CORS for the endpoints a
 * chat assistant calls from its servers (no cookies are ever involved, so a
 * permissive origin grants nothing), and RFC 6749 error bodies.
 */
import { NextResponse } from "next/server";
import type { OAuthError } from "./oauth";

const OAUTH_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};

export function oauthJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { ...OAUTH_CORS_HEADERS, "Cache-Control": "no-store", Pragma: "no-cache" },
  });
}

export function oauthError(err: OAuthError, status = err.status ?? 400): NextResponse {
  return oauthJson({ error: err.error, error_description: err.error_description }, status);
}

export function oauthPreflight(): NextResponse {
  return new NextResponse(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}
