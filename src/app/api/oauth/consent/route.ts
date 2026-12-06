import { NextRequest, NextResponse } from "next/server";
import { authorizeParamsFrom, checkConsent } from "@/lib/mcp/consent";
import { MAX_LIVE_CONNECTIONS, createAuthorizationCode, liveConnectionCount, redirectWith } from "@/lib/mcp/oauth";

/**
 * POST /{slug}/api/oauth/consent — the consent screen's Allow / Cancel.
 *
 * Re-runs every check the page ran (checkConsent), so a hand-built POST gets
 * nothing the page would not have offered. Same-origin only: the session
 * cookie is SameSite=Lax, which already keeps it off a cross-site POST, and a
 * foreign Origin is refused outright as well. On Allow it writes a one-time
 * code and sends the browser back to the assistant (303, so the browser
 * follows with a GET).
 */

function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function page(message: string, status: number): NextResponse {
  return new NextResponse(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return page("Cross-site request refused.", 403);
  const form = await request.formData().catch(() => null);
  if (!form) return page("Invalid form.", 400);

  const get = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : null;
  };
  const check = await checkConsent(authorizeParamsFrom(get));
  if (!check.ok) return page(check.message, check.signIn ? 401 : 403);
  const { request: req, user, tenantId, issuer } = check;

  const back = (params: Record<string, string>) =>
    NextResponse.redirect(redirectWith(req.redirectUri, { ...params, state: req.state, iss: issuer }), 303);

  if (get("decision") !== "allow") {
    return back({ error: "access_denied", error_description: "The person declined the connection" });
  }
  if ((await liveConnectionCount(tenantId, user.id)) >= MAX_LIVE_CONNECTIONS) {
    return back({
      error: "access_denied",
      error_description: `You already have ${MAX_LIVE_CONNECTIONS} assistant connections. Remove one in BoardDrive first.`,
    });
  }

  const code = await createAuthorizationCode({
    tenantId,
    userId: user.id,
    clientId: req.clientId,
    clientName: req.client.name,
    redirectUri: req.redirectUri,
    codeChallenge: req.codeChallenge,
  });
  return back({ code });
}
