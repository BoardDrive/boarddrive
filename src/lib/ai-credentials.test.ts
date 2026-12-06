import { describe, expect, it, vi } from "vitest";
import { gatewayAuthHeaders, resolveGatewayCredential } from "./ai-credentials";

const none = async () => null;
/** No key, but the operator opted in to the deployment's own token. */
const optedIn = async (k: string) => (k === "aiGatewayUseOidc" ? "true" : null);
const oidc = vi.fn(async () => "oidc-token");

describe("resolveGatewayCredential", () => {
  it("prefers the saved key", async () => {
    const c = await resolveGatewayCredential({
      env: { VERCEL: "1", AI_GATEWAY_API_KEY: "env-key" },
      readSetting: async () => " saved-key ",
      readOidc: oidc,
    });
    expect(c).toEqual({ token: "saved-key", method: "api-key" });
  });

  it("then AI_GATEWAY_API_KEY", async () => {
    const c = await resolveGatewayCredential({
      env: { VERCEL: "1", AI_GATEWAY_API_KEY: "env-key" },
      readSetting: none,
      readOidc: oidc,
    });
    expect(c).toEqual({ token: "env-key", method: "api-key" });
  });

  it("on Vercel with no key, uses the deployment's own OIDC token once opted in", async () => {
    const c = await resolveGatewayCredential({ env: { VERCEL: "1" }, readSetting: optedIn, readOidc: oidc });
    expect(c).toEqual({ token: "oidc-token", method: "oidc" });
  });

  it("sends nothing without a key or the opt-in, even on Vercel", async () => {
    const readOidc = vi.fn(async () => "x");
    expect(await resolveGatewayCredential({ env: { VERCEL: "1" }, readSetting: none, readOidc })).toBeNull();
    expect(readOidc).not.toHaveBeenCalled();
  });

  it("is null off Vercel with no key (AI then reads as off)", async () => {
    const readOidc = vi.fn(async () => "x");
    expect(await resolveGatewayCredential({ env: {}, readSetting: optedIn, readOidc })).toBeNull();
    expect(readOidc).not.toHaveBeenCalled();
  });

  it("never sends an OIDC token to a district's own endpoint", async () => {
    const c = await resolveGatewayCredential({
      env: { VERCEL: "1", AI_BASE_URL: "https://llm.example.org/v1" },
      readSetting: optedIn,
      readOidc: oidc,
    });
    expect(c).toBeNull();
  });

  it("is null when the OIDC token cannot be read", async () => {
    const c = await resolveGatewayCredential({
      env: { VERCEL: "1" },
      readSetting: optedIn,
      readOidc: async () => {
        throw new Error("no request context");
      },
    });
    expect(c).toBeNull();
  });

  it("names the auth method in the headers", () => {
    expect(gatewayAuthHeaders({ token: "t", method: "oidc" })).toEqual({
      Authorization: "Bearer t",
      "ai-gateway-auth-method": "oidc",
    });
  });
});
