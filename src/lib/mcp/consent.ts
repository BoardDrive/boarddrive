/**
 * The decision behind the consent screen and its POST: may THIS signed-in
 * person, in THIS district, approve THIS authorize request? One function so
 * the page that shows Allow and the route that acts on it cannot disagree.
 */
import { auth } from "@/lib/auth";
import { getAuthUser, type AuthenticatedUser } from "@/lib/api-auth";
import { getTenantContext } from "@/lib/tenant";
import { canUseMcpConnector } from "@/lib/permissions";
import { getMcpConfig } from "./config";
import {
  allowedRedirectHosts,
  validateAuthorizeRequest,
  type AuthorizeParams,
  type ValidAuthorizeRequest,
} from "./oauth";

type ConsentCheck =
  | { ok: true; request: ValidAuthorizeRequest; user: AuthenticatedUser; tenantId: string; issuer: string }
  | { ok: false; message: string; signIn?: boolean };

export async function checkConsent(params: AuthorizeParams): Promise<ConsentCheck> {
  const config = await getMcpConfig();
  if (!config) return { ok: false, message: "The AI assistant connector is not turned on." };

  const valid = validateAuthorizeRequest(params, config.url, await allowedRedirectHosts());
  if (!valid.ok) return { ok: false, message: valid.error.error_description };

  const { id: tenantId, slug } = await getTenantContext();
  if (!tenantId || slug !== valid.request.slug) {
    return { ok: false, message: "This connection request is for a different district." };
  }
  const user = await getAuthUser();
  if (!user) return { ok: false, message: "Sign in to continue.", signIn: true };
  if (!canUseMcpConnector(user.role)) {
    return {
      ok: false,
      message: "Connecting an AI assistant is available to board members, board presidents, admins and superusers.",
    };
  }
  // A connection outlives the session: approving one for the person you are
  // acting as would hand you their access after the impersonation ends.
  const session = await auth();
  if (session?.user?.impersonator) {
    return { ok: false, message: "Connect an assistant from your own account, not while acting as someone else." };
  }
  return { ok: true, request: valid.request, user, tenantId, issuer: config.url };
}

/** The authorize parameters from a query string or a form, as strings or null. */
export function authorizeParamsFrom(get: (key: string) => string | null | undefined): AuthorizeParams {
  const pick = (k: string) => {
    const v = get(k);
    return typeof v === "string" ? v : null;
  };
  return {
    client_id: pick("client_id"),
    redirect_uri: pick("redirect_uri"),
    response_type: pick("response_type"),
    code_challenge: pick("code_challenge"),
    code_challenge_method: pick("code_challenge_method"),
    state: pick("state"),
    resource: pick("resource"),
  };
}
