/**
 * Minting a realtime session credential on the AI Gateway.
 *
 * The voice bridge never holds the Gateway key. For each call the app mints a
 * short-lived, single-use client secret (`vcst_…`) and hands the bridge only
 * that, so a compromised bridge can open realtime sessions for the few minutes
 * a secret lives and nothing else — no text models, no spend beyond a call.
 *
 * This mirrors `gateway.experimental_realtime.getToken()` from
 * @ai-sdk/gateway 4.x (`mintClientSecret` + `toGatewayRealtimeUrl`) rather than
 * importing it: the app is on the AI SDK 6 line, whose gateway package has no
 * realtime support, and realtime is in beta. If the Gateway changes this
 * contract, this file and services/voice-bridge are the two places to update.
 */
import { gatewayAuthHeaders, resolveGatewayCredential } from "@/lib/ai-credentials";
import { getPlatformSetting } from "@/lib/settings";
import { AI_PROVIDER_DEFAULTS } from "@/ee/ai/provider-defaults";

const GATEWAY_ORIGIN = "https://ai-gateway.vercel.sh";
/** @ai-sdk/gateway's default baseURL; the realtime socket hangs off it. */
const GATEWAY_REALTIME_BASE = "wss://ai-gateway.vercel.sh/v4/ai";

/** Only needs to outlive the gap between minting and the bridge connecting. */
const CLIENT_SECRET_TTL_SECONDS = 120;

/**
 * The same two flags every text call carries (gatewayOptions in
 * openai-compat.ts), pinned to the secret. The Gateway refuses them in a
 * client-secret session's start frame ("pin it when minting the client
 * secret"), so this is the only place they can go — and pinning here means a
 * bridge holding the secret cannot open a session without them.
 */
const PINNED_PROVIDER_OPTIONS = {
  gateway: { zeroDataRetention: true, disallowPromptTraining: true },
} as const;

interface RealtimeCredential {
  model: string;
  url: string;
  token: string;
  expiresAt: number | null;
}

export async function getVoiceModel(): Promise<string> {
  return (await getPlatformSetting("aiModelVoice")) || AI_PROVIDER_DEFAULTS.vercel.modelVoice;
}

function realtimeSocketUrl(model: string): string {
  const url = new URL(`${GATEWAY_REALTIME_BASE}/realtime-model`);
  url.searchParams.set("ai-model-id", model);
  return url.toString();
}

export async function mintRealtimeCredential(model: string): Promise<RealtimeCredential> {
  // Same key every other model call uses (see getClient in openai-compat.ts).
  const cred = await resolveGatewayCredential();
  if (!cred) throw new Error("AI Gateway key is not configured");

  const res = await fetch(`${GATEWAY_ORIGIN}/v1/realtime/client-secrets`, {
    method: "POST",
    headers: { ...gatewayAuthHeaders(cred), "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      expiresIn: CLIENT_SECRET_TTL_SECONDS,
      providerOptions: PINNED_PROVIDER_OPTIONS,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    token?: unknown;
    expiresAt?: unknown;
    error?: unknown;
  };
  if (!res.ok || typeof json.token !== "string") {
    const detail = typeof json.error === "string" ? json.error : JSON.stringify(json.error ?? "");
    throw new Error(`Gateway realtime client secret failed (${res.status}): ${detail}`);
  }
  return {
    model,
    url: realtimeSocketUrl(model),
    token: json.token,
    expiresAt: typeof json.expiresAt === "number" ? json.expiresAt : null,
  };
}
