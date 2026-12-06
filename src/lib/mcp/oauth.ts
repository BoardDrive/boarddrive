/**
 * OAuth 2.1 for the MCP connector, so a chat assistant (claude.ai, ChatGPT,
 * grok.com) can connect through its "custom connector" settings: the person
 * pastes the server URL, signs in to BoardDrive, clicks Allow, and the
 * assistant receives tokens for that person. Nobody copies a secret.
 *
 * The pieces, and where they live:
 *
 *   services/mcp-server  /.well-known/oauth-protected-resource/d/{slug}/mcp
 *                        /.well-known/oauth-authorization-server
 *                        (static discovery JSON; the issuer is the service's
 *                        own origin, the endpoints are here in the app)
 *   POST /api/oauth/register     dynamic client registration (RFC 7591)
 *   GET  /api/oauth/authorize    validates, then sends the browser to
 *   GET  /{slug}/oauth/consent   the district's own login + an Allow screen
 *   POST /{slug}/api/oauth/consent  writes a one-time code, redirects back
 *   POST /api/oauth/token        code → tokens (PKCE), refresh → new tokens
 *
 * Rules that make it safe to leave registration open to anyone:
 *
 *   - **Clients are stateless.** A client id is a signed record of the name
 *     and redirect URIs it registered with (`signClientId`), so registering
 *     writes nothing and a forged or edited id fails its signature.
 *   - **Redirects go only to allowed hosts**, https only: the platform setting
 *     `mcpOAuthRedirectHosts`, defaulting to the big chat assistants. A
 *     stranger can still register a client, but cannot have a code delivered
 *     to a host they control. This is what keeps the connector to chat
 *     interfaces and away from arbitrary tools.
 *   - **PKCE S256 is mandatory**, and a code works once, within five minutes,
 *     for the client and redirect URI it was issued to.
 *   - **The district comes from the resource URL** (`/d/{slug}/mcp`, RFC 8707)
 *     and the person must sign in to that district. Tokens carry the district
 *     and the service names it on every call, so a token is good only at the
 *     URL it was issued for.
 *   - **Access tokens last an hour; refresh tokens rotate** on every use and
 *     lapse after 30 days unused. Every exchange and refresh re-checks the
 *     person's role, so a demotion ends the connection at the next refresh at
 *     the latest (and at the next tool call, which checks live).
 */
import crypto from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { mcpOauthCodes, mcpTokens, users } from "@/lib/db/schema";
import { getTenantById } from "@/lib/tenant";
import { canUseMcpConnector } from "@/lib/permissions";
import { getPlatformSetting } from "@/lib/settings";
import { getMcpConfig } from "./config";
import { hashMcpSecret, mintMcpSecret, parseMcpSecret } from "./tokens";

export const OAUTH_SCOPE = "agendas";
const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
/** Live connections one person may hold; each Allow click makes one. */
export const MAX_LIVE_CONNECTIONS = 10;

/**
 * Hosts a code may be sent back to when the platform setting is blank. A host
 * matches itself and its subdomains. These are the chat assistants this
 * connector is for; anything else is a platform admin's decision.
 */
const DEFAULT_REDIRECT_HOSTS = ["claude.ai", "chatgpt.com", "chat.openai.com", "grok.com", "x.ai"];

// ── Redirect URIs ────────────────────────────────────────────────────────────

export function parseRedirectHosts(setting: string | null | undefined): string[] {
  const hosts = (setting ?? "")
    .split(/[\s,]+/)
    .map((h) => h.trim().toLowerCase().replace(/^\.+|\.+$/g, ""))
    .filter((h) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h));
  return hosts.length ? hosts : DEFAULT_REDIRECT_HOSTS;
}

export async function allowedRedirectHosts(): Promise<string[]> {
  return parseRedirectHosts(await getPlatformSetting("mcpOAuthRedirectHosts").catch(() => null));
}

/** https, no credentials or fragment in the URL, and a host on the list. */
export function redirectUriAllowed(uri: unknown, hosts: string[]): uri is string {
  if (typeof uri !== "string" || uri.length > 2_000) return false;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return false;
  const host = url.hostname.toLowerCase();
  return hosts.some((h) => host === h || host.endsWith(`.${h}`));
}

// ── Clients ──────────────────────────────────────────────────────────────────

export interface OAuthClient {
  name: string;
  redirectUris: string[];
}

function clientKey(): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set");
  // Domain-separated so this signature can never be mistaken for any other use of AUTH_SECRET.
  return crypto.createHmac("sha256", secret).update("mcp-oauth-client-v1").digest();
}

export function signClientId(client: OAuthClient, key: Buffer = clientKey()): string {
  const body = Buffer.from(JSON.stringify({ n: client.name, r: client.redirectUris })).toString("base64url");
  const sig = crypto.createHmac("sha256", key).update(body).digest("base64url");
  return `bdc_${body}.${sig}`;
}

export function verifyClientId(clientId: unknown, key: Buffer = clientKey()): OAuthClient | null {
  if (typeof clientId !== "string" || clientId.length > 8_000) return null;
  const m = /^bdc_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(clientId);
  if (!m) return null;
  const expected = crypto.createHmac("sha256", key).update(m[1]).digest();
  const given = Buffer.from(m[2], "base64url");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8")) as { n?: unknown; r?: unknown };
    if (typeof parsed.n !== "string" || !Array.isArray(parsed.r)) return null;
    if (!parsed.r.every((u) => typeof u === "string")) return null;
    return { name: parsed.n, redirectUris: parsed.r as string[] };
  } catch {
    return null;
  }
}

/** A display name for the consent screen: printable, short, never empty. */
export function cleanClientName(raw: unknown, firstRedirect: string): string {
  const name = typeof raw === "string" ? raw.replace(/[^\p{L}\p{N} ._()'-]/gu, "").trim().slice(0, 60) : "";
  return name || new URL(firstRedirect).hostname;
}

// ── PKCE and resource ────────────────────────────────────────────────────────

const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

function validChallenge(challenge: unknown, method: unknown): challenge is string {
  return method === "S256" && typeof challenge === "string" && CHALLENGE_RE.test(challenge);
}

export function pkceMatches(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== "string" || !VERIFIER_RE.test(verifier)) return false;
  const computed = crypto.createHash("sha256").update(verifier).digest();
  const expected = Buffer.from(challenge, "base64url");
  return computed.length === expected.length && crypto.timingSafeEqual(computed, expected);
}

/** The MCP endpoint for one district — what a person pastes into their assistant. */
export function mcpResourceUrl(serverOrigin: string, slug: string): string {
  return `${serverOrigin}/d/${slug}/mcp`;
}

/** The district a resource URL names, or null when it is not this server's. */
export function districtFromResource(resource: unknown, serverOrigin: string): string | null {
  if (typeof resource !== "string") return null;
  let url: URL;
  try {
    url = new URL(resource);
  } catch {
    return null;
  }
  if (url.origin !== serverOrigin || url.search || url.hash) return null;
  const m = /^\/d\/([a-z0-9][a-z0-9-]{0,99})\/mcp\/?$/.exec(url.pathname);
  return m ? m[1] : null;
}

// ── The authorize request ────────────────────────────────────────────────────

export interface AuthorizeParams {
  client_id?: string | null;
  redirect_uri?: string | null;
  response_type?: string | null;
  code_challenge?: string | null;
  code_challenge_method?: string | null;
  state?: string | null;
  resource?: string | null;
}

export interface ValidAuthorizeRequest {
  client: OAuthClient;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  resource: string;
  slug: string;
}

/**
 * Checks shared by GET /api/oauth/authorize, the consent page and the consent
 * POST, so the three cannot disagree. `redirectable: false` means the client
 * or redirect URI itself is bad, and the error must be shown, not sent there.
 */
export function validateAuthorizeRequest(
  params: AuthorizeParams,
  serverOrigin: string,
  hosts: string[]
): { ok: true; request: ValidAuthorizeRequest } | { ok: false; redirectable: boolean; error: OAuthError } {
  const client = verifyClientId(params.client_id);
  if (!client) {
    return { ok: false, redirectable: false, error: { error: "invalid_client", error_description: "Unknown client" } };
  }
  const redirectUri = params.redirect_uri ?? "";
  // Registered AND still allowed: narrowing the host list takes effect at once.
  if (!client.redirectUris.includes(redirectUri) || !redirectUriAllowed(redirectUri, hosts)) {
    return {
      ok: false,
      redirectable: false,
      error: { error: "invalid_request", error_description: "redirect_uri is not registered for this client" },
    };
  }
  const fail = (error: string, error_description: string) => ({
    ok: false as const,
    redirectable: true,
    error: { error, error_description },
  });
  if (params.response_type !== "code") return fail("unsupported_response_type", "Only response_type=code is supported");
  if (!validChallenge(params.code_challenge, params.code_challenge_method)) {
    return fail("invalid_request", "PKCE with code_challenge_method=S256 is required");
  }
  const slug = districtFromResource(params.resource, serverOrigin);
  if (!slug) return fail("invalid_target", "resource must be this server's /d/{district}/mcp URL");
  if (params.state && params.state.length > 1_000) return fail("invalid_request", "state is too long");
  return {
    ok: true,
    request: {
      client,
      clientId: params.client_id!,
      redirectUri,
      codeChallenge: params.code_challenge!,
      state: params.state ?? null,
      resource: params.resource!,
      slug,
    },
  };
}

/** The client's redirect URI with OAuth result parameters added (RFC 6749 §4.1.2, RFC 9207 iss). */
export function redirectWith(
  redirectUri: string,
  params: Record<string, string | null | undefined>
): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  return url.toString();
}

// ── Codes and tokens ─────────────────────────────────────────────────────────

export type OAuthError = { error: string; error_description: string; status?: number };

interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** Called from the consent POST once the person clicked Allow. */
export async function createAuthorizationCode(args: {
  tenantId: string;
  userId: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
}): Promise<string> {
  const db = await getTenantDb(args.tenantId);
  const code = mintMcpSecret("code", args.tenantId);
  await db.insert(mcpOauthCodes).values({
    codeHash: code.hash,
    userId: args.userId,
    clientId: args.clientId,
    clientName: args.clientName,
    redirectUri: args.redirectUri,
    codeChallenge: args.codeChallenge,
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
  });
  return code.value;
}

/** Live connections this person holds, for the consent screen's cap. */
export async function liveConnectionCount(tenantId: string, userId: string): Promise<number> {
  const db = await getTenantDb(tenantId);
  const rows = await db.query.mcpTokens.findMany({
    where: and(
      eq(mcpTokens.userId, userId),
      isNull(mcpTokens.revokedAt),
      gt(mcpTokens.refreshExpiresAt, new Date())
    ),
    columns: { id: true },
  });
  return rows.length;
}

const invalidGrant = (description: string): OAuthError => ({
  error: "invalid_grant",
  error_description: description,
});

/** Is the connector on, the district active, and the person still in the audience? */
async function stillEligible(tenantId: string, userId: string): Promise<boolean> {
  if (!(await getMcpConfig())) return false;
  const tenant = await getTenantById(tenantId).catch(() => null);
  if (!tenant || tenant.status === "SUSPENDED") return false;
  const db = await getTenantDb(tenantId);
  const user = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { role: true } });
  return !!user?.role && canUseMcpConnector(user.role);
}

function newTokenPair(tenantId: string) {
  const access = mintMcpSecret("access", tenantId);
  const refresh = mintMcpSecret("refresh", tenantId);
  const now = Date.now();
  return {
    access,
    refresh,
    columns: {
      tokenHash: access.hash,
      hint: access.hint,
      expiresAt: new Date(now + ACCESS_TOKEN_TTL_SECONDS * 1000),
      refreshTokenHash: refresh.hash,
      refreshExpiresAt: new Date(now + REFRESH_TOKEN_TTL_MS),
    },
  };
}

function tokenResponse(pair: ReturnType<typeof newTokenPair>): TokenResponse {
  return {
    access_token: pair.access.value,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: pair.refresh.value,
    scope: OAUTH_SCOPE,
  };
}

export async function exchangeAuthorizationCode(args: {
  code: unknown;
  clientId: string;
  redirectUri: unknown;
  codeVerifier: unknown;
}): Promise<TokenResponse | OAuthError> {
  const parsed = parseMcpSecret("code", args.code);
  if (!parsed) return invalidGrant("Unknown authorization code");
  const db = await getTenantDb(parsed.tenantId).catch(() => null);
  if (!db) return invalidGrant("Unknown authorization code");

  // Spend the code first, atomically: a code replayed in parallel loses here.
  const [row] = await db
    .update(mcpOauthCodes)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(mcpOauthCodes.codeHash, hashMcpSecret((args.code as string).trim())),
        isNull(mcpOauthCodes.usedAt),
        gt(mcpOauthCodes.expiresAt, new Date())
      )
    )
    .returning();
  if (!row) return invalidGrant("The authorization code is invalid, expired or already used");
  if (row.clientId !== args.clientId) return invalidGrant("The code was issued to a different client");
  if (row.redirectUri !== args.redirectUri) return invalidGrant("redirect_uri does not match");
  if (!pkceMatches(args.codeVerifier, row.codeChallenge)) return invalidGrant("PKCE verification failed");
  if (!(await stillEligible(parsed.tenantId, row.userId))) {
    return invalidGrant("This account can no longer connect an assistant");
  }

  const pair = newTokenPair(parsed.tenantId);
  await db.insert(mcpTokens).values({
    userId: row.userId,
    name: row.clientName,
    clientId: row.clientId,
    ...pair.columns,
  });
  return tokenResponse(pair);
}

export async function refreshAccessToken(args: {
  refreshToken: unknown;
  clientId: string;
}): Promise<TokenResponse | OAuthError> {
  const parsed = parseMcpSecret("refresh", args.refreshToken);
  if (!parsed) return invalidGrant("Unknown refresh token");
  const db = await getTenantDb(parsed.tenantId).catch(() => null);
  if (!db) return invalidGrant("Unknown refresh token");

  const row = await db.query.mcpTokens.findFirst({
    where: and(
      eq(mcpTokens.refreshTokenHash, hashMcpSecret((args.refreshToken as string).trim())),
      isNull(mcpTokens.revokedAt),
      gt(mcpTokens.refreshExpiresAt, new Date())
    ),
  });
  if (!row) return invalidGrant("The refresh token is invalid, expired or was revoked");
  if (row.clientId !== args.clientId) return invalidGrant("The refresh token was issued to a different client");

  if (!(await stillEligible(parsed.tenantId, row.userId))) {
    await db.update(mcpTokens).set({ revokedAt: new Date() }).where(eq(mcpTokens.id, row.id));
    return invalidGrant("This account can no longer connect an assistant");
  }

  // Rotate, conditional on the old refresh hash so two refreshes racing with
  // the same token cannot both succeed.
  const pair = newTokenPair(parsed.tenantId);
  const [updated] = await db
    .update(mcpTokens)
    .set(pair.columns)
    .where(and(eq(mcpTokens.id, row.id), eq(mcpTokens.refreshTokenHash, row.refreshTokenHash!)))
    .returning({ id: mcpTokens.id });
  if (!updated) return invalidGrant("The refresh token was already used");
  return tokenResponse(pair);
}
