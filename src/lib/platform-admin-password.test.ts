import { afterEach, describe, expect, it } from "vitest";
import bcrypt from "bcryptjs";
import { platformAdminPasswordConfigured, verifyPlatformAdminPassword } from "./platform-admin-password";

afterEach(() => {
  delete process.env.PLATFORM_ADMIN_PASSWORD;
  delete process.env.PLATFORM_ADMIN_PASSWORD_HASH;
});

describe("platform admin password", () => {
  it("is not configured with neither variable", async () => {
    expect(platformAdminPasswordConfigured()).toBe(false);
    expect(await verifyPlatformAdminPassword("")).toBe(false);
  });

  it("accepts the plain PLATFORM_ADMIN_PASSWORD", async () => {
    process.env.PLATFORM_ADMIN_PASSWORD = "plain-secret-value";
    expect(platformAdminPasswordConfigured()).toBe(true);
    expect(await verifyPlatformAdminPassword("plain-secret-value")).toBe(true);
    expect(await verifyPlatformAdminPassword("plain-secret")).toBe(false);
  });

  it("prefers the hash when both are set", async () => {
    process.env.PLATFORM_ADMIN_PASSWORD = "plain-secret-value";
    process.env.PLATFORM_ADMIN_PASSWORD_HASH = await bcrypt.hash("hashed-secret", 4);
    expect(await verifyPlatformAdminPassword("hashed-secret")).toBe(true);
    expect(await verifyPlatformAdminPassword("plain-secret-value")).toBe(false);
  });
});
