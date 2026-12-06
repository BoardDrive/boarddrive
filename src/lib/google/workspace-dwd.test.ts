import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

/**
 * Domain-wide delegation with no key to sign with.
 *
 * The assertion is the whole thing. `sub` is the Workspace admin whose
 * authority the resulting token carries, `iss` is the service account being
 * delegated to, and `aud` has to be the token endpoint or Google rejects it.
 * Get `sub` wrong and the call runs as the service account itself — which for
 * Directory API means a quiet 403 rather than anything that names the cause.
 *
 * The other half is that this token cannot be refreshed: a `jwt-bearer`
 * exchange returns no refresh token, so the client has to be re-minted before
 * it lapses rather than handed to something that will try to refresh it.
 */

const federatedPrincipalAccessToken = vi.fn(async () => "federated-principal-token");
vi.mock("./federation", () => ({ federatedPrincipalAccessToken }));

const { federatedWorkspaceAdminAuth, clearWorkspaceDwdCache } = await import("./workspace-dwd");

const SA = "platform@boarddrive-123.iam.gserviceaccount.com";
const ADMIN = "admin@district.example.edu";
const SCOPES = ["https://www.googleapis.com/auth/admin.directory.group"];

const fetchMock = vi.fn();

/** The claims the last signJwt call asked Google to sign. */
function signedClaims(): Record<string, unknown> {
  const call = fetchMock.mock.calls.find(([url]) => String(url).includes("signJwt"))!;
  return JSON.parse(JSON.parse(call[1].body).payload);
}

function ok(body: unknown) {
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
}

function happyPath() {
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).includes("signJwt")) return ok({ signedJwt: "signed.jwt.here" });
    return ok({ access_token: "delegated-token", expires_in: 3600 });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  clearWorkspaceDwdCache();
  vi.stubGlobal("fetch", fetchMock);
  federatedPrincipalAccessToken.mockResolvedValue("federated-principal-token");
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearWorkspaceDwdCache();
});

describe("federatedWorkspaceAdminAuth", () => {
  it("asks Google to sign an assertion naming the admin as subject", async () => {
    happyPath();
    await federatedWorkspaceAdminAuth(SA, ADMIN, SCOPES);

    const claims = signedClaims();
    expect(claims.iss).toBe(SA);
    expect(claims.sub).toBe(ADMIN);
    expect(claims.scope).toBe(SCOPES.join(" "));
    expect(claims.aud).toBe("https://oauth2.googleapis.com/token");
    expect(claims.exp).toBeGreaterThan(claims.iat as number);
  });

  it("signs with the account's own managed key, authorised as the PRINCIPAL — not an impersonated copy of the account itself", async () => {
    // The bug this guards: calling signJwt with an already-impersonated
    // access token makes the caller IAM sees the SERVICE ACCOUNT, which would
    // need serviceAccountTokenCreator on ITSELF — a different grant from the
    // one this codebase actually makes (on the PRINCIPAL). Confirmed against
    // real GCP: the impersonated version failed with
    // PERMISSION_DENIED: iam.serviceAccounts.signJwt despite the correct
    // grant being in place.
    happyPath();
    await federatedWorkspaceAdminAuth(SA, ADMIN, SCOPES);

    const [url, init] = fetchMock.mock.calls.find(([u]) => String(u).includes("signJwt"))!;
    expect(url).toContain(encodeURIComponent(SA));
    expect(init.headers.Authorization).toBe("Bearer federated-principal-token");
    // No service account argument — a bare principal token, not one scoped to
    // impersonating a particular account.
    expect(federatedPrincipalAccessToken).toHaveBeenCalledWith([
      "https://www.googleapis.com/auth/cloud-platform",
    ]);
  });

  it("exchanges the signed assertion for a delegated access token", async () => {
    happyPath();
    const client = await federatedWorkspaceAdminAuth(SA, ADMIN, SCOPES);

    const [, init] = fetchMock.mock.calls.find(([u]) =>
      String(u).includes("oauth2.googleapis.com")
    )!;
    const params = new URLSearchParams(init.body);
    expect(params.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    expect(params.get("assertion")).toBe("signed.jwt.here");
    expect(client.credentials.access_token).toBe("delegated-token");
  });

  it("reuses a live token instead of re-minting per call", async () => {
    happyPath();
    const first = await federatedWorkspaceAdminAuth(SA, ADMIN, SCOPES);
    const second = await federatedWorkspaceAdminAuth(SA, ADMIN, SCOPES);
    expect(first).toBe(second);
    expect(fetchMock).toHaveBeenCalledTimes(2); // one sign + one exchange, not four
  });

  it("re-mints rather than serving a token that is about to lapse", async () => {
    // There is no refresh token to fall back on, so an expiring cache entry has
    // to be replaced before it is handed out, not after it fails.
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes("signJwt")) return ok({ signedJwt: "signed.jwt.here" });
      return ok({ access_token: "short-lived", expires_in: 30 });
    });
    const first = await federatedWorkspaceAdminAuth(SA, ADMIN, SCOPES);
    const second = await federatedWorkspaceAdminAuth(SA, ADMIN, SCOPES);
    expect(first).not.toBe(second);
  });

  it("does not reuse one admin's token for another subject", async () => {
    happyPath();
    const one = await federatedWorkspaceAdminAuth(SA, ADMIN, SCOPES);
    const two = await federatedWorkspaceAdminAuth(SA, "someone-else@district.example.edu", SCOPES);
    expect(one).not.toBe(two);
  });

  it("names the missing IAM grant when signing is refused", async () => {
    // A 403 here is almost always the one extra role this path needs beyond
    // every other federated call, so the message should say so rather than
    // leave someone reading GCP docs.
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      text: async () => "permission denied",
    });
    await expect(federatedWorkspaceAdminAuth(SA, ADMIN, SCOPES)).rejects.toThrow(
      /serviceAccountTokenCreator/
    );
  });

  it("points at domain-wide delegation when the exchange is refused", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).includes("signJwt")) return ok({ signedJwt: "signed.jwt.here" });
      return { ok: false, status: 401, text: async () => "unauthorized_client" };
    });
    await expect(federatedWorkspaceAdminAuth(SA, ADMIN, SCOPES)).rejects.toThrow(
      /domain-wide\s+delegation/
    );
  });
});
