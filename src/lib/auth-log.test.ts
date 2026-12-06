import { afterEach, describe, expect, it, vi } from "vitest";
import { logAuthEvent } from "./auth-log";

describe("logAuthEvent", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes one JSON line with a lowercased email and no token or URL", () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    logAuthEvent({
      event: "login",
      outcome: "failure",
      reason: "expired",
      provider: "resend",
      email: "Jane@Example.edu",
      claimedEmail: "Other@Example.edu",
    });
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0][0]);
    const parsed = JSON.parse(line) as Record<string, unknown>;
    expect(parsed.email).toBe("jane@example.edu");
    expect(parsed.claimedEmail).toBe("other@example.edu");
    expect(parsed.reason).toBe("expired");
    expect(parsed.level).toBe("warn");
    expect(parsed).not.toHaveProperty("token");
    expect(line.toLowerCase()).not.toContain("callback");
    expect(line).not.toMatch(/https?:\/\//);
  });

  it("logs a success at info and omits a blank email", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    logAuthEvent({
      event: "login",
      outcome: "success",
      email: "   ",
      provider: "google",
    });
    const parsed = JSON.parse(String(spy.mock.calls[0][0])) as Record<string, unknown>;
    expect(parsed.level).toBe("info");
    expect(parsed.outcome).toBe("success");
    expect(parsed).not.toHaveProperty("email");
  });

  it("writes an impersonation line with actor, target and tenant, at the level asked for", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const entry = {
      event: "impersonation_start" as const,
      outcome: "success" as const,
      reason: "SUPERUSER",
      actorId: "u1",
      actorRole: "SUPERUSER",
      email: "Boss@District.edu",
      targetId: "u2",
      targetRole: "STAFF",
      targetEmail: "Staff@District.edu",
      tenantId: "t1",
    };
    logAuthEvent(entry, "info");
    expect(warn).not.toHaveBeenCalled();
    const parsed = JSON.parse(String(log.mock.calls[0][0])) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      level: "info",
      event: "impersonation_start",
      email: "boss@district.edu",
      targetEmail: "staff@district.edu",
      targetRole: "STAFF",
      tenantId: "t1",
    });

    logAuthEvent({ ...entry, reason: "PLATFORM_ADMIN", actorRole: "PLATFORM_ADMIN" }, "warn");
    expect(JSON.parse(String(warn.mock.calls[0][0])).level).toBe("warn");
  });
});
