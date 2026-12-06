import crypto from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// ── Mocked storage for the exchange tests ───────────────────────────────────
const store = {
  codes: [] as Array<Record<string, unknown>>,
  tokens: [] as Array<Record<string, unknown>>,
  userRole: "BOARD_MEMBER" as string | null,
};
const configOn = vi.fn();

vi.mock("./config", () => ({ getMcpConfig: () => configOn() }));
vi.mock("@/lib/settings", () => ({ getPlatformSetting: async () => null }));
vi.mock("@/lib/tenant", () => ({
  getTenantById: async (id: string) => ({ id, slug: "board", plan: "PRO", status: "ACTIVE" }),
}));
vi.mock("drizzle-orm", async (orig) => {
  // Conditions are evaluated by the fake db below, so they only need to carry
  // what they compare.
  const real = await orig<typeof import("drizzle-orm")>();
  return {
    ...real,
    eq: (col: { name: string }, v: unknown) => ({ op: "eq", col: col.name, v }),
    gt: (col: { name: string }, v: unknown) => ({ op: "gt", col: col.name, v }),
    isNull: (col: { name: string }) => ({ op: "isNull", col: col.name }),
    and: (...c: unknown[]) => ({ op: "and", c }),
  };
});
type Cond = { op: string; col?: string; v?: unknown; c?: Cond[] };
const camel = (s: string) => s.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase());
function matches(row: Record<string, unknown>, cond: Cond): boolean {
  if (cond.op === "and") return cond.c!.every((x) => matches(row, x));
  const val = row[camel(cond.col!)];
  if (cond.op === "eq") return val === cond.v;
  if (cond.op === "isNull") return val == null;
  if (cond.op === "gt") return val instanceof Date && val > (cond.v as Date);
  return false;
}
vi.mock("@/lib/db/tenant-db", async () => {
  const schema = await import("@/lib/db/schema");
  const tableRows = (t: unknown) => (t === schema.mcpOauthCodes ? store.codes : store.tokens);
  return {
    getTenantDb: async () => ({
      query: {
        mcpTokens: { findFirst: async ({ where }: { where: Cond }) => store.tokens.find((r) => matches(r, where)) },
        users: { findFirst: async () => (store.userRole ? { role: store.userRole } : undefined) },
      },
      insert: (t: unknown) => ({
        values: async (v: Record<string, unknown>) => {
          tableRows(t).push({ id: crypto.randomUUID(), revokedAt: null, usedAt: null, ...v });
        },
      }),
      update: (t: unknown) => ({
        set: (v: Record<string, unknown>) => ({
          where: (where: Cond) => {
            const run = () => {
              const hits = tableRows(t).filter((r) => matches(r, where));
              hits.forEach((r) => Object.assign(r, v));
              return hits;
            };
            return Object.assign(Promise.resolve().then(run), { returning: async () => run() });
          },
        }),
      }),
    }),
  };
});

import {
  createAuthorizationCode,
  districtFromResource,
  exchangeAuthorizationCode,
  parseRedirectHosts,
  pkceMatches,
  redirectUriAllowed,
  refreshAccessToken,
  signClientId,
  validateAuthorizeRequest,
  verifyClientId,
} from "./oauth";

const TENANT = "0f8b5f8e-1c2d-4e3f-9a0b-123456789abc";
const SERVER = "https://mcp.example.com";
const HOSTS = parseRedirectHosts(null);
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const verifier = "v".repeat(50);
const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");

beforeAll(() => {
  process.env.AUTH_SECRET = "test-secret";
});

describe("redirect URIs", () => {
  it("allows https to a listed chat assistant and its subdomains", () => {
    expect(redirectUriAllowed(REDIRECT, HOSTS)).toBe(true);
    expect(redirectUriAllowed("https://chatgpt.com/connector_platform_oauth_redirect", HOSTS)).toBe(true);
    expect(redirectUriAllowed("https://www.claude.ai/cb", HOSTS)).toBe(true);
  });

  it("refuses everything else", () => {
    expect(redirectUriAllowed("http://claude.ai/cb", HOSTS)).toBe(false);
    expect(redirectUriAllowed("https://claude.ai.evil.com/cb", HOSTS)).toBe(false);
    expect(redirectUriAllowed("https://evilclaude.ai/cb", HOSTS)).toBe(false);
    expect(redirectUriAllowed("https://user:pw@claude.ai/cb", HOSTS)).toBe(false);
    expect(redirectUriAllowed("https://claude.ai/cb#frag", HOSTS)).toBe(false);
    expect(redirectUriAllowed("http://localhost:3000/cb", HOSTS)).toBe(false);
    expect(redirectUriAllowed("javascript:alert(1)", HOSTS)).toBe(false);
  });

  it("takes the platform list when set, the defaults when blank", () => {
    expect(parseRedirectHosts("claude.ai, example.org")).toEqual(["claude.ai", "example.org"]);
    expect(parseRedirectHosts("  ")).toEqual(HOSTS);
  });
});

describe("client ids", () => {
  it("round-trip what was registered", () => {
    const id = signClientId({ name: "Claude", redirectUris: [REDIRECT] });
    expect(verifyClientId(id)).toEqual({ name: "Claude", redirectUris: [REDIRECT] });
  });

  it("reject an edited or forged id", () => {
    const id = signClientId({ name: "Claude", redirectUris: [REDIRECT] });
    const [body, sig] = id.slice(4).split(".");
    const forged = Buffer.from(JSON.stringify({ n: "Claude", r: ["https://evil.example/cb"] })).toString("base64url");
    expect(verifyClientId(`bdc_${forged}.${sig}`)).toBeNull();
    expect(verifyClientId(`bdc_${body}.${sig.slice(0, -2)}xx`)).toBeNull();
    expect(verifyClientId("anything")).toBeNull();
  });
});

describe("PKCE and resource", () => {
  it("checks the S256 verifier", () => {
    expect(pkceMatches(verifier, challenge)).toBe(true);
    expect(pkceMatches("w".repeat(50), challenge)).toBe(false);
    expect(pkceMatches("short", challenge)).toBe(false);
  });

  it("reads the district from this server's URL only", () => {
    expect(districtFromResource(`${SERVER}/d/board/mcp`, SERVER)).toBe("board");
    expect(districtFromResource(`https://other.example/d/board/mcp`, SERVER)).toBeNull();
    expect(districtFromResource(`${SERVER}/mcp`, SERVER)).toBeNull();
    expect(districtFromResource(`${SERVER}/d/Board/mcp`, SERVER)).toBeNull();
  });
});

describe("validateAuthorizeRequest", () => {
  const base = () => ({
    client_id: signClientId({ name: "Claude", redirectUris: [REDIRECT] }),
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    resource: `${SERVER}/d/board/mcp`,
  });

  it("accepts a complete request", () => {
    const r = validateAuthorizeRequest(base(), SERVER, HOSTS);
    expect(r.ok && r.request.slug).toBe("board");
  });

  it("never redirects to a URI the client did not register", () => {
    const r = validateAuthorizeRequest({ ...base(), redirect_uri: "https://claude.ai/other" }, SERVER, HOSTS);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.redirectable).toBe(false);
  });

  it("stops honouring a host the platform removed from the list", () => {
    const r = validateAuthorizeRequest(base(), SERVER, ["chatgpt.com"]);
    expect(!r.ok && r.redirectable).toBe(false);
  });

  it("requires PKCE S256 and a resource", () => {
    expect(validateAuthorizeRequest({ ...base(), code_challenge_method: "plain" }, SERVER, HOSTS).ok).toBe(false);
    expect(validateAuthorizeRequest({ ...base(), code_challenge: null }, SERVER, HOSTS).ok).toBe(false);
    expect(validateAuthorizeRequest({ ...base(), resource: null }, SERVER, HOSTS).ok).toBe(false);
  });
});

describe("code and refresh exchange", () => {
  const clientId = () => signClientId({ name: "Claude", redirectUris: [REDIRECT] });

  beforeEach(() => {
    store.codes.length = 0;
    store.tokens.length = 0;
    store.userRole = "BOARD_MEMBER";
    configOn.mockReset().mockResolvedValue({ url: SERVER, secret: "s" });
  });

  async function code() {
    return createAuthorizationCode({
      tenantId: TENANT,
      userId: "u1",
      clientId: clientId(),
      clientName: "Claude",
      redirectUri: REDIRECT,
      codeChallenge: challenge,
    });
  }

  it("issues tokens once for the right verifier, client and redirect", async () => {
    const c = await code();
    const tokens = await exchangeAuthorizationCode({ code: c, clientId: clientId(), redirectUri: REDIRECT, codeVerifier: verifier });
    expect("access_token" in tokens && tokens.access_token).toMatch(/^bdmcp_/);
    expect("refresh_token" in tokens && tokens.refresh_token).toMatch(/^bdmcpr_/);
    expect(store.tokens).toHaveLength(1);

    const replay = await exchangeAuthorizationCode({ code: c, clientId: clientId(), redirectUri: REDIRECT, codeVerifier: verifier });
    expect("error" in replay && replay.error).toBe("invalid_grant");
  });

  it("refuses a wrong verifier, another client, or another redirect", async () => {
    const other = signClientId({ name: "Other", redirectUris: [REDIRECT] });
    expect("error" in (await exchangeAuthorizationCode({ code: await code(), clientId: clientId(), redirectUri: REDIRECT, codeVerifier: "w".repeat(50) }))).toBe(true);
    expect("error" in (await exchangeAuthorizationCode({ code: await code(), clientId: other, redirectUri: REDIRECT, codeVerifier: verifier }))).toBe(true);
    expect("error" in (await exchangeAuthorizationCode({ code: await code(), clientId: clientId(), redirectUri: "https://claude.ai/x", codeVerifier: verifier }))).toBe(true);
    expect(store.tokens).toHaveLength(0);
  });

  it("refuses a person who is no longer in the connector audience", async () => {
    store.userRole = "STAFF";
    const r = await exchangeAuthorizationCode({ code: await code(), clientId: clientId(), redirectUri: REDIRECT, codeVerifier: verifier });
    expect("error" in r).toBe(true);
  });

  it("rotates on refresh, and an old refresh token stops working", async () => {
    const first = await exchangeAuthorizationCode({ code: await code(), clientId: clientId(), redirectUri: REDIRECT, codeVerifier: verifier });
    if ("error" in first) throw new Error(first.error_description);

    const second = await refreshAccessToken({ refreshToken: first.refresh_token, clientId: clientId() });
    if ("error" in second) throw new Error(second.error_description);
    expect(second.access_token).not.toBe(first.access_token);
    expect(second.refresh_token).not.toBe(first.refresh_token);

    const reused = await refreshAccessToken({ refreshToken: first.refresh_token, clientId: clientId() });
    expect("error" in reused && reused.error).toBe("invalid_grant");
  });

  it("ends the connection at refresh once the person is demoted", async () => {
    const first = await exchangeAuthorizationCode({ code: await code(), clientId: clientId(), redirectUri: REDIRECT, codeVerifier: verifier });
    if ("error" in first) throw new Error(first.error_description);
    store.userRole = "READER";
    const r = await refreshAccessToken({ refreshToken: first.refresh_token, clientId: clientId() });
    expect("error" in r).toBe(true);
    expect(store.tokens[0].revokedAt).toBeInstanceOf(Date);
  });

  it("stops everything when the platform switch is off", async () => {
    const c = await code();
    configOn.mockResolvedValue(null);
    const r = await exchangeAuthorizationCode({ code: c, clientId: clientId(), redirectUri: REDIRECT, codeVerifier: verifier });
    expect("error" in r).toBe(true);
  });
});
