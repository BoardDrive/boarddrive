import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

/**
 * Phase 0, the half that does not need Google.
 *
 * `federation.test.ts` covers configuration. This covers the *exchange* — what
 * actually goes on the wire, and when. Three things are pinned here because all
 * three were discovered empirically rather than read off the docs, and all three
 * would fail silently or expensively in production:
 *
 *  1. **The exchange runs through `platformFetch`.** It did not, originally.
 *     `transporterOptions` reaches the client's own transporter but NOT the
 *     `StsCredentials` that performs the exchange, so every token exchange went
 *     out through gaxios' default fetch — `node-fetch` on the server, the exact
 *     library `./gaxios-fetch.ts` exists to keep out of a Next render. See
 *     `adoptTransporter` in ./federation.ts. These tests are the regression
 *     guard: if a library upgrade renames that internal, they fail here rather
 *     than in a render.
 *  2. **When a fresh Vercel OIDC token is required.** This is the whole
 *     `waitUntil` risk from the plan doc §4.1, and it is not knowable by
 *     reading the library.
 *  3. **The two-hop scope split.** STS issues a cloud-platform token to the
 *     federated principal; the caller's narrower scopes land on the
 *     impersonated token. Worth knowing before reasoning about least privilege.
 *
 * What this CANNOT tell you: whether real STS accepts a real Vercel token, and
 * whether Vercel's request context survives into `waitUntil`. Those need the
 * deployed route — see src/app/api/platform/federation-check.
 */

const getVercelOidcToken = vi.fn(async () => "oidc-token-from-request");
vi.mock("@vercel/oidc", () => ({ getVercelOidcToken }));

const { federatedAuth, federatedPrincipalAccessToken, clearFederationCache } = await import(
  "./federation"
);

const SA = "platform@boarddrive-123.iam.gserviceaccount.com";
const DRIVE = ["https://www.googleapis.com/auth/drive"];

type Recorded = { url: string; body: string };
let requests: Recorded[] = [];

/** Seconds from now the impersonated token should claim to expire. */
let impersonationTtlSeconds = 3600;

const fetchMock = vi.fn(async (input: unknown, init: { body?: unknown } = {}) => {
  const url = String(input);
  requests.push({ url, body: String(init?.body ?? "") });

  if (url.startsWith("https://sts.googleapis.com/")) {
    return json({
      access_token: "federated-sts-token",
      issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
      token_type: "Bearer",
      expires_in: 3600,
    });
  }
  if (url.includes("generateAccessToken")) {
    return json({
      accessToken: "impersonated-token",
      expireTime: new Date(Date.now() + impersonationTtlSeconds * 1000).toISOString(),
    });
  }
  throw new Error(`unexpected request to ${url}`);
});

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const ENV = {
  GCP_WORKLOAD_IDENTITY_PROJECT_NUMBER: "123456789",
  GCP_WORKLOAD_IDENTITY_POOL_ID: "vercel",
  GCP_WORKLOAD_IDENTITY_PROVIDER_ID: "vercel-oidc",
};
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  requests = [];
  impersonationTtlSeconds = 3600;
  getVercelOidcToken.mockClear();
  getVercelOidcToken.mockResolvedValue("oidc-token-from-request");
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  clearFederationCache();
});

afterEach(() => {
  for (const k of Object.keys(ENV)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.unstubAllGlobals();
  clearFederationCache();
});

const sts = () => requests.find((r) => r.url.startsWith("https://sts.googleapis.com/"));
const impersonation = () => requests.find((r) => r.url.includes("generateAccessToken"));

describe("the token exchange", () => {
  it("goes through platformFetch, both hops", async () => {
    // The regression guard for adoptTransporter(). Without it neither of these
    // is intercepted here — they leave the process through node-fetch.
    await federatedAuth(SA, DRIVE).getAccessToken();

    expect(sts(), "STS exchange did not use our fetch").toBeDefined();
    expect(impersonation(), "impersonation did not use our fetch").toBeDefined();
  });

  it("presents the Vercel token against the configured pool provider", async () => {
    const token = await federatedAuth(SA, DRIVE).getAccessToken();

    const params = new URLSearchParams(sts()!.body);
    expect(params.get("audience")).toBe(
      "//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/vercel/providers/vercel-oidc"
    );
    expect(params.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:token-exchange");
    expect(params.get("subject_token")).toBe("oidc-token-from-request");
    expect(params.get("subject_token_type")).toBe("urn:ietf:params:oauth:token-type:jwt");
    expect(token).toBe("impersonated-token");
  });

  it("narrows scopes on the impersonated token, not on the exchange", async () => {
    // STS always issues cloud-platform to the federated principal; the caller's
    // scopes apply to the token it impersonates with. So least privilege here
    // is enforced by the IAM bindings on each service account, not by the scope
    // we ask STS for.
    await federatedAuth(SA, DRIVE).getAccessToken();

    expect(new URLSearchParams(sts()!.body).get("scope")).toBe(
      "https://www.googleapis.com/auth/cloud-platform"
    );
    expect(JSON.parse(impersonation()!.body).scope).toEqual(DRIVE);
  });

  it("impersonates a district's own account for district Drive work", async () => {
    const district = "bd-willow@boarddrive-123.iam.gserviceaccount.com";
    await federatedAuth(district, DRIVE).getAccessToken();
    expect(impersonation()!.url).toContain(`serviceAccounts/${district}:generateAccessToken`);
  });
});

describe("the federated principal's own token (no impersonation)", () => {
  // federatedPrincipalAccessToken exists for exactly one caller —
  // workspace-dwd.ts's signJwt call — and the property that matters is
  // structural: it must NOT impersonate anything, because IAM has to see the
  // caller as the PRINCIPAL, not as an already-impersonated service account.
  // Found the hard way: the first version of workspace-dwd.ts built its
  // signJwt call from an impersonated token and failed against real GCP with
  // PERMISSION_DENIED: iam.serviceAccounts.signJwt, despite the principalSet
  // correctly holding serviceAccountTokenCreator on the target account.

  it("makes exactly one request — STS only, no impersonation hop", async () => {
    await federatedPrincipalAccessToken(DRIVE);

    expect(requests).toHaveLength(1);
    expect(sts()).toBeDefined();
    expect(impersonation()).toBeUndefined();
  });

  it("does not collide with an impersonating client cached for the same scopes", async () => {
    // federatedAuth(SA, scopes) and federatedPrincipalAccessToken(scopes) must
    // be cached separately — sharing a cache key would let one silently serve
    // the other's client.
    await federatedAuth(SA, DRIVE).getAccessToken();
    requests = [];

    await federatedPrincipalAccessToken(DRIVE);

    expect(sts()).toBeDefined();
    expect(impersonation()).toBeUndefined();
  });
});

describe("when a fresh OIDC token is required", () => {
  it("does not touch the request context while the impersonated token is live", async () => {
    // The bounded case: one subject token per client per token lifetime, so a
    // warm isolate serves Drive calls without needing a request context.
    const auth = federatedAuth(SA, DRIVE);
    await auth.getAccessToken();
    await auth.getAccessToken();
    await auth.getAccessToken();

    expect(getVercelOidcToken).toHaveBeenCalledTimes(1);
  });

  it("asks again once the impersonated token nears expiry", async () => {
    // THE waitUntil RISK, made concrete: a refresh needs a NEW Vercel token, so
    // background work that outlives its request is one expiry away from
    // failing. Mitigation is to bound post-response work, not to hope.
    impersonationTtlSeconds = 60; // inside the library's eager-refresh window
    const auth = federatedAuth(SA, DRIVE);
    await auth.getAccessToken();
    await auth.getAccessToken();

    expect(getVercelOidcToken.mock.calls.length).toBeGreaterThan(1);
  });

  it("fails loudly when there is no request context to read it from", async () => {
    // Never a silent fallback to a stored key — that would restore the reach
    // federation exists to remove.
    getVercelOidcToken.mockRejectedValueOnce(new Error("missing x-vercel-oidc-token"));

    await expect(federatedAuth(SA, DRIVE).getAccessToken()).rejects.toThrow(
      /no Vercel OIDC token available/
    );
  });
});
