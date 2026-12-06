import { describe, expect, it, vi } from "vitest";

/**
 * SMTP is the self-hosted path (a district's own Google Workspace relay), so
 * its config rules decide whether a district's email works at all: anything
 * half-set must read as "not configured" rather than fail every send, and
 * there must be no way to select a plaintext connection.
 */
vi.mock("@/lib/settings", () => ({ getPlatformSettings: async () => ({}) }));

const { resolveEmailConfig } = await import("./send");
const { defaultSecurityForPort, describeSmtpError } = await import("./smtp");

const BASE = {
  emailProvider: "smtp",
  emailFrom: "BoardDrive <boarddrive@district.org>",
  smtpHost: "smtp-relay.gmail.com",
};

describe("resolveEmailConfig — smtp", () => {
  it("defaults to port 587 with STARTTLS and no login", () => {
    expect(resolveEmailConfig(BASE)).toEqual({
      provider: "smtp",
      from: BASE.emailFrom,
      host: "smtp-relay.gmail.com",
      port: 587,
      security: "starttls",
      user: null,
      password: null,
    });
  });

  it("uses implicit TLS on port 465 unless told otherwise", () => {
    expect(resolveEmailConfig({ ...BASE, smtpPort: "465" })).toMatchObject({ port: 465, security: "tls" });
    expect(resolveEmailConfig({ ...BASE, smtpPort: "465", smtpSecurity: "starttls" })).toMatchObject({
      security: "starttls",
    });
  });

  it("carries a user and password pair", () => {
    expect(
      resolveEmailConfig({ ...BASE, smtpUser: "boarddrive@district.org", smtpPassword: "app-password" })
    ).toMatchObject({ user: "boarddrive@district.org", password: "app-password" });
  });

  it.each([
    ["no host", { ...BASE, smtpHost: "" }],
    ["no From address", { ...BASE, emailFrom: "" }],
    ["a user without a password", { ...BASE, smtpUser: "a@district.org" }],
    ["a password without a user", { ...BASE, smtpPassword: "secret" }],
    ["a non-numeric port", { ...BASE, smtpPort: "587a" }],
    ["port 0", { ...BASE, smtpPort: "0" }],
    ["a port above 65535", { ...BASE, smtpPort: "70000" }],
    ["a plaintext security mode", { ...BASE, smtpSecurity: "none" }],
  ])("is not configured with %s", (_label, settings) => {
    expect(resolveEmailConfig(settings)).toBeNull();
  });

  it("never falls back to another provider's credentials", () => {
    expect(resolveEmailConfig({ ...BASE, smtpHost: "", resendApiKey: "re_x" })).toBeNull();
  });
});

describe("smtp helpers", () => {
  it("maps ports to their TLS mode", () => {
    expect(defaultSecurityForPort(465)).toBe("tls");
    expect(defaultSecurityForPort(587)).toBe("starttls");
    expect(defaultSecurityForPort(25)).toBe("starttls");
  });

  it("reports the server's refusal without inventing detail", () => {
    const err = Object.assign(new Error("Invalid login"), {
      code: "EAUTH",
      responseCode: 535,
      response: "535-5.7.8 Username and Password not accepted",
    });
    expect(describeSmtpError(err)).toBe("EAUTH 535 535-5.7.8 Username and Password not accepted");
  });
});
