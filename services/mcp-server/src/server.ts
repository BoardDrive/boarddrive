import http from "node:http";
import { createAppClient } from "./app-client.js";
import { createHandler } from "./handler.js";
import { createRateLimiter } from "./rate-limit.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`[mcp] ${name} is required`);
    process.exit(1);
  }
  return value;
}

function httpsOrigin(name: string, value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    console.error(`[mcp] ${name} is not a URL`);
    process.exit(1);
  }
  const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) {
    console.error(`[mcp] ${name} must be https:// (http is allowed for localhost only)`);
    process.exit(1);
  }
  return parsed.origin;
}

// The service secret and every person's token travel to the app.
const appOrigin = httpsOrigin("APP_URL", required("APP_URL"));
// This service's own public origin: the OAuth issuer, and what goes in every
// /d/{slug}/mcp URL. Must match the app's "MCP server URL" platform setting.
const railwayDomain = process.env.RAILWAY_PUBLIC_DOMAIN;
const publicOrigin = httpsOrigin(
  "PUBLIC_URL",
  process.env.PUBLIC_URL || (railwayDomain ? `https://${railwayDomain}` : required("PUBLIC_URL"))
);

const handler = createHandler({
  client: createAppClient({ appUrl: appOrigin, secret: required("MCP_SERVER_SECRET") }),
  limiter: createRateLimiter(Number(process.env.RATE_LIMIT_PER_MINUTE) || 60),
  version: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? "0.1.0",
  publicUrl: publicOrigin,
  appUrl: appOrigin,
});

const port = Number(process.env.PORT) || 8080;
http
  .createServer((req, res) => {
    handler(req, res).catch((err) => {
      console.error("[mcp] unhandled:", err instanceof Error ? err.message : err);
      if (!res.headersSent) res.writeHead(500).end();
    });
  })
  .listen(port, () => console.log(`[mcp] listening on :${port} as ${publicOrigin}, app ${appOrigin}`));
