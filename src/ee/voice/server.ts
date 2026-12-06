/**
 * Server-side plumbing shared by the phone-briefing routes: configuration,
 * the bridge's shared-secret check, and resolving a call token to its row.
 */
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { getPlatformSetting } from "@/lib/settings";
import { getTenantDb } from "@/lib/db/tenant-db";
import { phoneCalls, users } from "@/lib/db/schema";
import { getTenantById } from "@/lib/tenant";
import { featureEnabled } from "@/lib/features-server";
import type { Plan } from "@/lib/types";
import { verifyCallToken } from "./call-token";
import type { PhoneCallKind } from "./call-kinds";
import type { TwilioConfig } from "./twilio";

export async function getTwilioConfig(): Promise<TwilioConfig | null> {
  const [accountSid, authToken, fromNumber] = await Promise.all([
    getPlatformSetting("twilioAccountSid"),
    getPlatformSetting("twilioAuthToken"),
    getPlatformSetting("twilioFromNumber"),
  ]);
  if (!accountSid || !authToken || !fromNumber) return null;
  return { accountSid, authToken, fromNumber };
}

interface BridgeConfig {
  /** https:// origin of the bridge; its WebSocket is the wss:// twin. */
  httpUrl: string;
  streamUrl: string;
  secret: string;
}

export async function getBridgeConfig(): Promise<BridgeConfig | null> {
  const [url, secret] = await Promise.all([
    getPlatformSetting("voiceBridgeUrl"),
    getPlatformSetting("voiceBridgeSecret"),
  ]);
  if (!url || !secret) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  // Audio and the per-call token travel to this host, so plaintext is refused
  // everywhere but a local bridge.
  const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) return null;
  const httpUrl = parsed.origin;
  const streamUrl = `${httpUrl.replace(/^http/, "ws")}/twilio`;
  return { httpUrl, streamUrl, secret };
}

/** Constant-time check of the bridge's `Authorization: Bearer <secret>`. */
export async function bridgeAuthorized(request: Request): Promise<boolean> {
  const secret = await getPlatformSetting("voiceBridgeSecret");
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = crypto.createHash("sha256").update(presented).digest();
  const b = crypto.createHash("sha256").update(secret).digest();
  return presented.length > 0 && crypto.timingSafeEqual(a, b);
}

/**
 * Ask the bridge whether it can take another call before dialing anyone.
 * The Gateway limits concurrent realtime sessions per Vercel team — shared by
 * every district — and a call that is answered and then refused is far worse
 * than a "lines are busy" before the phone rings. Fails closed.
 *
 * "full" is the bridge saying no; "unreachable" is anything else (a rejected
 * secret, a timeout, a bad answer), logged here because the caller's refusal
 * is otherwise silent and reads to the person exactly like a busy line.
 */
export async function bridgeHasCapacity(bridge: BridgeConfig): Promise<"available" | "full" | "unreachable"> {
  try {
    const res = await fetch(`${bridge.httpUrl}/capacity`, {
      headers: { Authorization: `Bearer ${bridge.secret}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      const hint = res.status === 401 ? " (voiceBridgeSecret does not match the bridge's VOICE_BRIDGE_SECRET)" : "";
      console.error(`[voice/capacity] bridge answered ${res.status}${hint}`);
      return "unreachable";
    }
    const json = (await res.json()) as { available?: unknown };
    return json.available === true ? "available" : "full";
  } catch (err) {
    console.error("[voice/capacity] bridge check failed:", err instanceof Error ? err.message : err);
    return "unreachable";
  }
}

type PhoneCallRow = typeof phoneCalls.$inferSelect;

type ResolvedCall =
  | { kind: "briefing"; tenantId: string; plan: Plan; call: PhoneCallRow & { meetingId: string } }
  | { kind: "feature_request"; tenantId: string; plan: Plan; call: PhoneCallRow };

/**
 * Token → the call it names, in the tenant it names. Null for a bad token, a
 * missing row, a suspended district, or a call whose kind has since been
 * switched off — every caller treats all of those the same way.
 *
 * Each kind is checked against its own switch, so turning off briefings for a
 * district does not cut off a feature-request call, or the reverse.
 */
export async function resolveCallToken(token: unknown): Promise<ResolvedCall | null> {
  const claims = verifyCallToken(typeof token === "string" ? token : null);
  if (!claims) return null;
  const tenant = await getTenantById(claims.tenantId);
  if (!tenant || tenant.status === "SUSPENDED") return null;
  const plan = tenant.plan as Plan;
  const db = await getTenantDb(tenant.id);
  const call = await db.query.phoneCalls.findFirst({ where: eq(phoneCalls.id, claims.callId) });
  if (!call) return null;

  const kind = call.kind as PhoneCallKind;
  if (kind === "feature_request") {
    // The platform switch and the caller's role, both live: a superuser
    // demoted mid-call loses the tools on the next turn.
    if ((await getPlatformSetting("featureRequestCallsEnabled")) !== "true") return null;
    const user = await db.query.users.findFirst({
      where: eq(users.id, call.userId),
      columns: { role: true },
    });
    if (user?.role !== "SUPERUSER") return null;
    return { kind, tenantId: tenant.id, plan, call };
  }
  if (kind !== "briefing" || !call.meetingId) return null;
  if (!(await featureEnabled("aiPhoneBriefingEnabled", { tenantId: tenant.id, plan }))) {
    return null;
  }
  return { kind, tenantId: tenant.id, plan, call: { ...call, meetingId: call.meetingId } };
}

/**
 * The origin Twilio is told to call back, and therefore the origin its
 * signature covers. AUTH_URL first, for the same reason sign-in emails use it:
 * a forged Host header must not choose where a webhook lands.
 */
export function publicOrigin(request: Request): string {
  const fromEnv = process.env.AUTH_URL?.trim().replace(/\/$/, "");
  return fromEnv || new URL(request.url).origin;
}
