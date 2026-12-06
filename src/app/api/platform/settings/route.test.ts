import { beforeEach, describe, expect, it, vi } from "vitest";

let rows: { key: string; value: string }[] = [];

vi.mock("@/lib/api-auth", () => ({
  requireRole: async () => ({ user: { id: "pa", email: "pa@example.org", role: "PLATFORM_ADMIN" } }),
}));
vi.mock("@/lib/db/control", () => ({
  getControlDb: () => ({ select: () => ({ from: async () => rows }) }),
}));
vi.mock("@/lib/google/credentials", () => ({ clearAuthCache: () => {} }));

const { GET } = await import("./route");

beforeEach(() => {
  rows = [];
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.REVIEW_TOOL_ENABLED;
  delete process.env.VOICE_BRIDGE_URL;
});

describe("GET /api/platform/settings", () => {
  it("reports settings the environment supplies, masking credentials", async () => {
    process.env.TWILIO_AUTH_TOKEN = "real-twilio-token";
    process.env.REVIEW_TOOL_ENABLED = "true";
    const body = await (await GET()).json();
    expect(body.env.reviewToolEnabled).toEqual({ envVar: "REVIEW_TOOL_ENABLED", value: "true" });
    expect(body.env.twilioAuthToken).toEqual({ envVar: "TWILIO_AUTH_TOKEN", value: "__SET__" });
    expect(JSON.stringify(body)).not.toContain("real-twilio-token");
  });

  it("treats a saved value as winning, and a blank saved value as not saved", async () => {
    process.env.REVIEW_TOOL_ENABLED = "true";
    process.env.VOICE_BRIDGE_URL = "https://bridge.example.org";
    rows = [
      { key: "reviewToolEnabled", value: "false" },
      { key: "voiceBridgeUrl", value: "" },
    ];
    const body = await (await GET()).json();
    expect(body.data.reviewToolEnabled).toBe("false");
    expect(body.env).not.toHaveProperty("reviewToolEnabled");
    expect(body.env.voiceBridgeUrl).toEqual({
      envVar: "VOICE_BRIDGE_URL",
      value: "https://bridge.example.org",
    });
  });
});
