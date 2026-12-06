/**
 * The credential every model call sends to the Vercel AI Gateway.
 *
 * In order:
 *   1. the platform setting `aiApiKey` (env fallback `AI_API_KEY`) — what the
 *      hosted service and any install with a typed key uses;
 *   2. `AI_GATEWAY_API_KEY` in the environment — the name Vercel's own docs and
 *      SDK use, so an install that followed them works too;
 *   3. **the deployment's own Vercel OIDC token**, when the operator opted in
 *      with `aiGatewayUseOidc` = "true" (env `AI_GATEWAY_USE_OIDC=true`). On
 *      Vercel the gateway accepts the project's OIDC token in place of a key,
 *      billed to the team that owns the project, so a district's copy needs no
 *      key to make. It is an opt-in rather than automatic because turning AI on
 *      is a disclosure decision the install guide leaves to the district: with
 *      no key and no opt-in, nothing is sent.
 *
 * With `AI_BASE_URL` set (a district's own OpenAI-compatible endpoint), only
 * 1 and 2 apply: an OIDC token means nothing to another provider.
 *
 * `null` means no credential at all, and AI then reads as off everywhere
 * (`isAiEnabled`, the feature resolver), so an upload does not try to call a
 * model it cannot reach.
 */
import { getVercelOidcToken } from "@vercel/oidc";
import { getPlatformSetting } from "@/lib/settings";

export type GatewayCredential = { token: string; method: "api-key" | "oidc" };

function onVercel(env: Record<string, string | undefined>): boolean {
  return env.VERCEL === "1" || !!env.VERCEL_OIDC_TOKEN;
}

export async function resolveGatewayCredential(
  opts: {
    env?: Record<string, string | undefined>;
    readSetting?: (key: string) => Promise<string | null | undefined>;
    readOidc?: () => Promise<string>;
  } = {}
): Promise<GatewayCredential | null> {
  const env = opts.env ?? process.env;
  const readSetting = opts.readSetting ?? getPlatformSetting;

  const typed = (await readSetting("aiApiKey").catch(() => null))?.trim();
  if (typed) return { token: typed, method: "api-key" };
  const envKey = env.AI_GATEWAY_API_KEY?.trim();
  if (envKey) return { token: envKey, method: "api-key" };

  if (env.AI_BASE_URL?.trim() || !onVercel(env)) return null;
  const optIn = (await readSetting("aiGatewayUseOidc").catch(() => null))?.trim().toLowerCase();
  if (optIn !== "true") return null;
  try {
    const token = await (opts.readOidc ?? getVercelOidcToken)();
    return token ? { token, method: "oidc" } : null;
  } catch {
    // Outside a request on Vercel, or the project has OIDC switched off.
    return null;
  }
}

/** Headers for a raw `fetch` to the gateway with this credential. */
export function gatewayAuthHeaders(cred: GatewayCredential): Record<string, string> {
  return {
    Authorization: `Bearer ${cred.token}`,
    "ai-gateway-auth-method": cred.method,
  };
}

/** True when some credential is available — the "is AI set up at all" question. */
export async function aiCredentialsAvailable(): Promise<boolean> {
  return (await resolveGatewayCredential()) !== null;
}
