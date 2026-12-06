/**
 * Voice bridge — carries phone-briefing audio between Twilio Media Streams and
 * an AI Gateway realtime session. See README.md.
 *
 * Holds no credentials beyond the shared bridge secret: the Gateway credential
 * for each call is minted by the app, lives two minutes, and opens one session.
 */
import http from "node:http";
import crypto from "node:crypto";
import { WebSocketServer } from "ws";
import { Call } from "./call";
import type { GatewayAudioMode } from "./audio";
import { parseAllowedOrigins } from "./app-origins";

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`[voice-bridge] ${name} is required`);
    process.exit(1);
  }
  return value;
}

const PORT = Number(process.env.PORT ?? 8080);
const APP_URL = required("APP_URL").replace(/\/$/, "");
/** Other deployments this bridge may serve, comma-separated origins. APP_URL is always allowed. */
const ALLOWED_APP_ORIGINS = parseAllowedOrigins(APP_URL, process.env.APP_URLS);
const SECRET = required("VOICE_BRIDGE_SECRET");
/** Keep at or under the Vercel team's concurrent realtime-session limit. */
const MAX_CONCURRENT_CALLS = Number(process.env.MAX_CONCURRENT_CALLS ?? 10);
const AUDIO_MODE: GatewayAudioMode = process.env.GATEWAY_AUDIO === "pcm16" ? "pcm16" : "pcmu";

let active = 0;

function authorized(req: http.IncomingMessage): boolean {
  const header = req.headers.authorization ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = crypto.createHash("sha256").update(presented).digest();
  const b = crypto.createHash("sha256").update(SECRET).digest();
  return presented.length > 0 && crypto.timingSafeEqual(a, b);
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  // The app asks before dialing, so nobody is called into a full bridge.
  if (req.method === "GET" && req.url === "/capacity") {
    if (!authorized(req)) {
      res.writeHead(401).end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ available: active < MAX_CONCURRENT_CALLS, active, max: MAX_CONCURRENT_CALLS }));
    return;
  }
  res.writeHead(404).end();
});

// Twilio cannot send an Authorization header on a Media Stream. What makes a
// connection worth anything is the call token in its `start` message, which
// the app verifies and will honour for exactly one session.
//
// `maxPayload` is small on purpose: a media frame is a few hundred bytes of
// base64 audio, and the library's default (100 MiB) lets anyone who can open a
// socket make the bridge buffer a hundred megabytes before it reads a word.
const MAX_FRAME_BYTES = 64 * 1024;
const wss = new WebSocketServer({ server, path: "/twilio", maxPayload: MAX_FRAME_BYTES });
wss.on("connection", (socket) => {
  if (active >= MAX_CONCURRENT_CALLS) {
    socket.close(1013, "busy");
    return;
  }
  active++;
  new Call(socket, {
    app: { appUrl: APP_URL, secret: SECRET },
    allowedAppOrigins: ALLOWED_APP_ORIGINS,
    audioMode: AUDIO_MODE,
    onEnd: () => {
      active--;
    },
  });
});

server.listen(PORT, () => {
  console.log(`[voice-bridge] listening on :${PORT} (audio ${AUDIO_MODE}, max ${MAX_CONCURRENT_CALLS} calls, apps: ${[...ALLOWED_APP_ORIGINS].map((o) => new URL(o).host).join(", ")})`);
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    // Stop taking calls; let the ones in progress finish (the platform's own
    // shutdown grace decides how long that can be).
    server.close();
    wss.close();
  });
}
