import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

/**
 * The sidebar's "switch to platform admin" entry decides only whether to OFFER
 * a sign-in — but it is the one place in the app where a tenant-controlled
 * value (`users.email`, writable by any district SUPERUSER) is compared against
 * the platform admin's identity. So what this covers is the blast radius of
 * getting that wrong: the resolver must never look at anything but "should we
 * draw a door", and must draw nothing when there is no door to open.
 */

const getPlatformSettings = vi.fn();
vi.mock("./settings", () => ({
  getPlatformSettings: (keys: string[]) => getPlatformSettings(keys),
}));

import { resolvePlatformSwitch } from "./platform-switch";

const ADMIN = "ops@example.com";

function googleConfigured() {
  getPlatformSettings.mockResolvedValue({
    googleClientId: "id",
    googleClientSecret: "secret",
  });
}

function googleUnconfigured() {
  getPlatformSettings.mockResolvedValue({
    googleClientId: null,
    googleClientSecret: null,
  });
}

describe("resolvePlatformSwitch", () => {
  beforeEach(() => {
    getPlatformSettings.mockReset();
    process.env.PLATFORM_ADMIN_EMAIL = ADMIN;
    delete process.env.PLATFORM_ADMIN_PASSWORD_HASH;
  });

  afterEach(() => {
    delete process.env.PLATFORM_ADMIN_EMAIL;
    delete process.env.PLATFORM_ADMIN_PASSWORD_HASH;
  });

  it("offers Google when the district session's email is the platform admin's", async () => {
    googleConfigured();
    await expect(
      resolvePlatformSwitch({ email: ADMIN, role: "SUPERUSER" })
    ).resolves.toBe("google");
  });

  it("matches case-insensitively and ignores surrounding whitespace", async () => {
    googleConfigured();
    process.env.PLATFORM_ADMIN_EMAIL = `  ${ADMIN.toUpperCase()} `;
    await expect(
      resolvePlatformSwitch({ email: "Ops@Example.com", role: "ADMIN" })
    ).resolves.toBe("google");
  });

  it("falls back to the env password when there is no OAuth client", async () => {
    googleUnconfigured();
    process.env.PLATFORM_ADMIN_PASSWORD_HASH = "$2a$12$hash";
    await expect(
      resolvePlatformSwitch({ email: ADMIN, role: "SUPERUSER" })
    ).resolves.toBe("password");
  });

  it("draws nothing when neither sign-in is configured", async () => {
    googleUnconfigured();
    await expect(
      resolvePlatformSwitch({ email: ADMIN, role: "SUPERUSER" })
    ).resolves.toBeNull();
  });

  it("never offers the switch to a different address", async () => {
    googleConfigured();
    for (const email of [
      "superuser@example.com",
      // Near-misses that must not pass: a prefix, a lookalike domain, and the
      // shadow row's sentinel address.
      "ops@example.com.evil.test",
      "ops@example.co",
      "platform-admin@boarddrive.invalid",
      null,
      undefined,
      "",
    ]) {
      await expect(
        resolvePlatformSwitch({ email, role: "SUPERUSER" })
      ).resolves.toBeNull();
    }
    // Not one of those reached the settings table — the identity check comes
    // first, so an ordinary session pays nothing for this.
    expect(getPlatformSettings).not.toHaveBeenCalled();
  });

  it("stays off when PLATFORM_ADMIN_EMAIL is unset", async () => {
    googleConfigured();
    delete process.env.PLATFORM_ADMIN_EMAIL;
    await expect(
      resolvePlatformSwitch({ email: ADMIN, role: "SUPERUSER" })
    ).resolves.toBeNull();
  });

  it("stays off for a session that is already the platform admin", async () => {
    googleConfigured();
    await expect(
      resolvePlatformSwitch({ email: ADMIN, role: "PLATFORM_ADMIN" })
    ).resolves.toBeNull();
  });

  it("offers a plain return when the platform admin is in their own district", async () => {
    // The "Open" self case: both identities are the platform address. No
    // sign-in is needed to get back, so no settings read happens either.
    await expect(
      resolvePlatformSwitch({
        email: ADMIN,
        role: "SUPERUSER",
        impersonatorEmail: ADMIN,
      })
    ).resolves.toBe("return");
    expect(getPlatformSettings).not.toHaveBeenCalled();
  });

  it("stays off for an overlay that is somebody else — that keeps its banner", async () => {
    googleConfigured();
    // A superuser (whose address happens to be the platform admin's) wearing a
    // staff member's identity: the operator underneath is NOT the platform
    // admin, so this must not offer a one-click hop into /platform.
    await expect(
      resolvePlatformSwitch({
        email: ADMIN,
        role: "STAFF",
        impersonatorEmail: "someone-else@example.com",
      })
    ).resolves.toBeNull();
  });

  it("does not offer a return to an impersonated user who is not the admin", async () => {
    googleConfigured();
    await expect(
      resolvePlatformSwitch({
        email: "staff@example.com",
        role: "STAFF",
        impersonatorEmail: ADMIN,
      })
    ).resolves.toBeNull();
  });
});
