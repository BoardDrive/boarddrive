import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/settings", () => ({
  getPlatformSetting: async (k: string) => (k === "aiApiKey" ? "test-key" : null),
}));

import { mintRealtimeCredential } from "./gateway-realtime";

describe("mintRealtimeCredential", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("pins the zero-retention flags on the client secret", async () => {
    const fetchMock = vi.fn(async () => Response.json({ token: "vcst_x", expiresAt: 1 }));
    vi.stubGlobal("fetch", fetchMock);

    const cred = await mintRealtimeCredential("spacexai/grok-voice-think-fast-2.0");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://ai-gateway.vercel.sh/v1/realtime/client-secrets");
    expect(JSON.parse(init.body as string).providerOptions).toEqual({
      gateway: { zeroDataRetention: true, disallowPromptTraining: true },
    });
    expect(cred.token).toBe("vcst_x");
  });
});
