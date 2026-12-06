/**
 * The bridge's only view of district data: two app routes, authenticated with
 * the shared bridge secret plus the per-call token Twilio handed us.
 */

export interface SessionPayload {
  gateway: { url: string; token: string; model: string };
  /** Provider-neutral realtime session config, forwarded as-is. */
  session: Record<string, unknown>;
  wrapUpInstructions: string;
  wrapUpAfterSeconds: number;
  hangUpAfterSeconds: number;
  endCallTool: string;
  /**
   * Appended to the instructions when the recorded greeting played, in place
   * of the bridge's own agenda-briefing note. Absent on a briefing.
   */
  greetingNote?: string;
}

export interface AppClientConfig {
  appUrl: string;
  secret: string;
}

/**
 * find_in_document downloads, parses and ranks a whole PDF on a cold cache —
 * seconds, not milliseconds — so tool calls get longer than the session fetch.
 * The app caps its own model call at 8 seconds inside this.
 */
const SESSION_TIMEOUT_MS = 15_000;
const TOOL_TIMEOUT_MS = 25_000;

async function post<T>(
  config: AppClientConfig,
  path: string,
  body: unknown,
  timeoutMs = SESSION_TIMEOUT_MS
): Promise<T> {
  const res = await fetch(`${config.appUrl}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`${path} answered ${res.status}`);
  }
  return (await res.json()) as T;
}

export function fetchSession(config: AppClientConfig, token: string): Promise<SessionPayload> {
  return post<SessionPayload>(config, "/api/webhooks/voice/session", { token });
}

export async function runTool(
  config: AppClientConfig,
  token: string,
  name: string,
  args: string
): Promise<string> {
  try {
    const { output } = await post<{ output: string }>(
      config,
      "/api/webhooks/voice/tools",
      { token, name, arguments: args },
      TOOL_TIMEOUT_MS
    );
    return output;
  } catch (err) {
    // The model gets something it can say out loud rather than silence.
    console.error("[voice-bridge] tool call failed:", name, err instanceof Error ? err.message : err);
    return JSON.stringify({ error: "That lookup failed. Apologize briefly and offer to try again." });
  }
}
