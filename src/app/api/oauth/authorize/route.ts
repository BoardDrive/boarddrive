import { NextRequest, NextResponse, connection } from "next/server";
import { getMcpConfig } from "@/lib/mcp/config";
import { allowedRedirectHosts, redirectWith, validateAuthorizeRequest } from "@/lib/mcp/oauth";
import { getTenantBySlug } from "@/lib/tenant";

/**
 * GET /api/oauth/authorize — where a chat assistant sends the person's browser.
 * Validates the request, then hands it to the district's consent page
 * (/{slug}/oauth/consent), which the proxy puts behind that district's login.
 * The district is the one named in the `resource` URL the person pasted.
 *
 * A bad client or redirect URI is shown here, never sent anywhere; once the
 * redirect URI is known good, other errors go back to it as RFC 6749 says.
 */

function errorPage(message: string, status = 400): NextResponse {
  return new NextResponse(`BoardDrive could not start this connection: ${message}`, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function GET(request: NextRequest) {
  // Was `dynamic = "force-dynamic"`. Cache Components rejects that config, and
  // without it the build would run this handler's queries while prerendering.
  await connection();
  const config = await getMcpConfig();
  if (!config) return errorPage("the AI assistant connector is not enabled.", 404);

  const q = request.nextUrl.searchParams;
  const result = validateAuthorizeRequest(
    {
      client_id: q.get("client_id"),
      redirect_uri: q.get("redirect_uri"),
      response_type: q.get("response_type"),
      code_challenge: q.get("code_challenge"),
      code_challenge_method: q.get("code_challenge_method"),
      state: q.get("state"),
      resource: q.get("resource"),
    },
    config.url,
    await allowedRedirectHosts()
  );
  if (!result.ok) {
    if (!result.redirectable) return errorPage(result.error.error_description);
    return NextResponse.redirect(
      redirectWith(q.get("redirect_uri")!, {
        error: result.error.error,
        error_description: result.error.error_description,
        state: q.get("state"),
        iss: config.url,
      })
    );
  }
  const req = result.request;
  const tenant = await getTenantBySlug(req.slug);
  if (!tenant || tenant.status === "SUSPENDED") {
    return NextResponse.redirect(
      redirectWith(req.redirectUri, {
        error: "invalid_target",
        error_description: "Unknown district",
        state: req.state,
        iss: config.url,
      })
    );
  }

  const next = new URL(`/${tenant.slug}/oauth/consent`, request.nextUrl.origin);
  next.searchParams.set("client_id", req.clientId);
  next.searchParams.set("redirect_uri", req.redirectUri);
  next.searchParams.set("response_type", "code");
  next.searchParams.set("code_challenge", req.codeChallenge);
  next.searchParams.set("code_challenge_method", "S256");
  next.searchParams.set("resource", req.resource);
  if (req.state) next.searchParams.set("state", req.state);
  return NextResponse.redirect(next);
}
