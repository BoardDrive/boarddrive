import { beforeEach, describe, expect, it, vi } from "vitest";

const featureEnabled = vi.fn();
const tenantSetting = vi.fn();
const checkBriefingAccess = vi.fn();
const placeBriefingCall = vi.fn();
const phoneOnFile = vi.fn();

vi.mock("@/lib/features-server", () => ({ featureEnabled: (...a: unknown[]) => featureEnabled(...a) }));
vi.mock("@/lib/settings", () => ({ getTenantSetting: (...a: unknown[]) => tenantSetting(...a) }));
vi.mock("@/lib/disclosure-log", () => ({ recordDisclosure: async () => null }));
vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async () => ({ query: { users: { findFirst: async () => ({ phone: phoneOnFile() }) } } }),
}));
vi.mock("@/ee", () => ({
  checkBriefingAccess: (...a: unknown[]) => checkBriefingAccess(...a),
  placeBriefingCall: (...a: unknown[]) => placeBriefingCall(...a),
  normalizePhoneNumber: (v: unknown) => (typeof v === "string" && /^\+\d{11}$/.test(v) ? v : null),
}));

import { MCP_TOOLS, McpToolError, maskPhone, mcpToolsFor, runMcpTool } from "./tools";
import type { McpCaller } from "./tokens";

const caller: McpCaller = {
  tenantId: "0f8b5f8e-1c2d-4e3f-9a0b-123456789abc",
  tenantSlug: "board",
  plan: "PRO",
  tokenId: "tok-1",
  user: { id: "u1", email: "m@x.org", name: "Member", role: "BOARD_MEMBER" },
};
const MEETING = "11111111-2222-4333-8444-555555555555";
const ctx = { origin: "https://app.test" };

beforeEach(() => {
  featureEnabled.mockReset().mockResolvedValue(true);
  tenantSetting.mockReset().mockResolvedValue(null);
  checkBriefingAccess.mockReset().mockResolvedValue({ ok: true });
  placeBriefingCall.mockReset().mockResolvedValue({ ok: true, callId: "call-1" });
  phoneOnFile.mockReset().mockReturnValue("+16305551234");
});

describe("mcpToolsFor", () => {
  it("offers the call tool only when phone briefings are on for this person", async () => {
    const on = await mcpToolsFor(caller);
    expect(on.map((t) => t.name)).toContain("call_me_about_meeting");

    featureEnabled.mockResolvedValue(false);
    expect((await mcpToolsFor(caller)).map((t) => t.name)).toEqual(MCP_TOOLS.map((t) => t.name));

    featureEnabled.mockResolvedValue(true);
    tenantSetting.mockResolvedValue("someone-else@x.org");
    expect((await mcpToolsFor(caller)).map((t) => t.name)).not.toContain("call_me_about_meeting");
  });

  it("gives the assistant no way to name a number", async () => {
    const tool = (await mcpToolsFor(caller)).find((t) => t.name === "call_me_about_meeting")!;
    expect(Object.keys(tool.inputSchema.properties)).toEqual(["meeting_id"]);
    expect(tool.inputSchema.additionalProperties).toBe(false);
  });
});

describe("call_me_about_meeting", () => {
  it("dials the number on file and never one the assistant passes", async () => {
    const out = await runMcpTool(caller, "call_me_about_meeting", { meeting_id: MEETING, phone: "+19995550000" }, ctx);
    expect(placeBriefingCall).toHaveBeenCalledWith(
      expect.objectContaining({ phone: "+16305551234", rememberPhone: false, meetingId: MEETING, origin: ctx.origin })
    );
    expect(JSON.stringify(out)).not.toContain("6305551234");
    expect(JSON.stringify(out)).toContain("1234");
  });

  it("runs the same access check as the Call me dialog, and stops on a refusal", async () => {
    checkBriefingAccess.mockResolvedValue({ ok: false, status: 403, error: "The review call is not available for this meeting." });
    await expect(runMcpTool(caller, "call_me_about_meeting", { meeting_id: MEETING }, ctx)).rejects.toThrow(
      "The review call is not available for this meeting."
    );
    expect(placeBriefingCall).not.toHaveBeenCalled();
  });

  it("asks for a number to be saved in the app when none is on file", async () => {
    phoneOnFile.mockReturnValue(null);
    await expect(runMcpTool(caller, "call_me_about_meeting", { meeting_id: MEETING }, ctx)).rejects.toBeInstanceOf(McpToolError);
    expect(placeBriefingCall).not.toHaveBeenCalled();
  });

  it("passes the service's refusal through (busy line, daily cap, call in progress)", async () => {
    placeBriefingCall.mockResolvedValue({ ok: false, status: 409, error: "A call to you is already in progress." });
    await expect(runMcpTool(caller, "call_me_about_meeting", { meeting_id: MEETING }, ctx)).rejects.toThrow(
      "already in progress"
    );
  });
});

describe("maskPhone", () => {
  it("keeps the last four digits only", () => {
    expect(maskPhone("+16305551234")).toBe("your number ending in 1234");
  });
});
