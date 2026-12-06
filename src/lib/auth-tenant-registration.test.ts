import { afterEach, describe, expect, it, vi } from "vitest";
import { tenantRegistration } from "./auth-tenant-registration";

afterEach(() => vi.restoreAllMocks());

describe("tenantRegistration", () => {
  it("is 'registered' when the registry has the tenant", async () => {
    expect(await tenantRegistration("t-1", async () => ({}) as never)).toBe("registered");
  });

  it("is 'gone' when the registry has no such tenant, without logging an error", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await tenantRegistration("t-1", async () => null)).toBe("gone");
    expect(err).not.toHaveBeenCalled();
  });

  it("is 'unknown' and logs when the registry cannot be read", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await tenantRegistration("t-1", async () => {
      throw new Error("registry down");
    });
    expect(result).toBe("unknown");
    expect(err).toHaveBeenCalledTimes(1);
  });
});
