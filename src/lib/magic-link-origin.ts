/**
 * Where a minted sign-in link should point.
 *
 * Two deliveries, two rules:
 *
 *  - Email still prefers AUTH_URL. A forged `x-forwarded-host` must not be
 *    able to send a victim's inbox to an attacker origin.
 *  - Copy / QR must use the origin the admin is actually browsing. The token
 *    is stored in THIS process's tenant DB and hashed with THIS process's
 *    AUTH_SECRET. Baking AUTH_URL into a QR when that URL is a different
 *    deploy (local AUTH_URL pointing at a Vercel preview) sends the scanner
 *    to a server that cannot redeem the token, and they land on login.
 */
export type MagicLinkOriginKind = "email" | "display";

function authUrlOrigin(): string | null {
  const authUrl = process.env.AUTH_URL?.trim().replace(/\/$/, "");
  return authUrl || null;
}

export function requestOriginFromHeaders(request: Request): string | null {
  const headers = request.headers;
  const forwardedHost = headers.get("x-forwarded-host");
  const forwardedProto = headers.get("x-forwarded-proto");
  if (forwardedHost) {
    const proto = forwardedProto?.split(",")[0]?.trim() || "https";
    return `${proto}://${forwardedHost.split(",")[0]?.trim()}`;
  }
  const host = headers.get("host");
  if (host) {
    const proto = host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https";
    return `${proto}://${host}`;
  }
  try {
    return new URL(request.url).origin;
  } catch {
    return null;
  }
}

export function magicLinkOrigin(request: Request, kind: MagicLinkOriginKind): string | null {
  const fromRequest = requestOriginFromHeaders(request);
  const fromEnv = authUrlOrigin();
  if (kind === "email") return fromEnv ?? fromRequest;
  return fromRequest ?? fromEnv;
}

export function isLoopbackHost(host: string): boolean {
  const hostname = host.replace(/:\d+$/, "").toLowerCase();
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}
