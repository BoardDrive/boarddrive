/**
 * The service's only link to district data: the app's
 * /api/webhooks/mcp/tools route. Every request carries the service secret
 * (proves it came through here) and the person's own token (says who it is
 * for); the app checks both and applies every visibility and redaction rule.
 * Nothing here caches tool results.
 */

export interface ToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: { type: "object"; [key: string]: unknown };
}

export interface AppConfig {
  appUrl: string;
  secret: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/** The person's token was refused — tell the assistant to reconnect. */
export class UnauthorizedError extends Error {}

export type ToolCallResult =
  | { ok: true; output: unknown }
  | { ok: false; message: string };

export function createAppClient(config: AppConfig) {
  const doFetch = config.fetch ?? fetch;
  const endpoint = `${config.appUrl.replace(/\/+$/, "")}/api/webhooks/mcp/tools`;
  const timeoutMs = config.timeoutMs ?? 30_000;

  /** The district is the one in the URL the request arrived on; the app refuses a token from any other. */
  function headers(token: string, district: string): Record<string, string> {
    return {
      Authorization: `Bearer ${config.secret}`,
      "X-BoardDrive-Token": token,
      "X-BoardDrive-District": district,
      "Content-Type": "application/json",
    };
  }

  return {
    async listTools(token: string, district: string): Promise<ToolDefinition[]> {
      const res = await doFetch(endpoint, {
        headers: headers(token, district),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 401) throw new UnauthorizedError("token refused");
      if (!res.ok) throw new Error(`app answered ${res.status}`);
      const json = (await res.json()) as { tools?: ToolDefinition[] };
      return Array.isArray(json.tools) ? json.tools : [];
    },

    async callTool(token: string, district: string, name: string, args: unknown): Promise<ToolCallResult> {
      const res = await doFetch(endpoint, {
        method: "POST",
        headers: headers(token, district),
        body: JSON.stringify({ name, arguments: args ?? {} }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 401) throw new UnauthorizedError("token refused");
      const json = (await res.json().catch(() => ({}))) as {
        output?: unknown;
        isError?: boolean;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        return { ok: false, message: json.error ?? `BoardDrive could not run ${name} (HTTP ${res.status}).` };
      }
      if (json.isError) return { ok: false, message: json.message ?? "Refused" };
      return { ok: true, output: json.output };
    },
  };
}

export type AppClient = ReturnType<typeof createAppClient>;
