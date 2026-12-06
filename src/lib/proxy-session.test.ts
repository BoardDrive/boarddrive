import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encode, type JWT } from "next-auth/jwt";
import {
  NEEDS_FULL_AUTH,
  proxySessionFromToken,
  readProxySession,
} from "./proxy-session";
import { IMPERSONATION_COOKIE } from "./impersonation";

const SECRET = "test-secret-for-proxy-session-0123456789";
const INSECURE = "authjs.session-token";
const SECURE = "__Secure-authjs.session-token";

const member: JWT = {
  id: "user-1",
  role: "BOARD_MEMBER",
  tenantId: "tenant-1",
  tenantSlug: "district",
  // An hour and more old: the case that used to send the proxy to the database.
  refreshedAt: Date.now() - 3 * 60 * 60_000,
};

async function requestWith(cookies: Record<string, string>) {
  const cookie = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return { headers: new Headers({ cookie }) };
}

describe("proxySessionFromToken", () => {
  it("maps a tenant member's claims without touching the database", () => {
    expect(proxySessionFromToken(member, false)).toEqual({
      user: { role: "BOARD_MEMBER", tenantId: "tenant-1", tenantSlug: "district" },
    });
  });

  it("reads a token with no tenant as PUBLIC, like the session callback", () => {
    expect(proxySessionFromToken({ id: "u", role: "STAFF", tenantId: null }, false)).toEqual({
      user: { role: "PUBLIC", tenantId: undefined, tenantSlug: undefined },
    });
  });

  it("defers to the full auth() for impersonation", () => {
    expect(proxySessionFromToken(member, true)).toBe(NEEDS_FULL_AUTH);
  });

  it("defers to the full auth() for the platform admin (live revocation)", () => {
    expect(proxySessionFromToken({ ...member, role: "PLATFORM_ADMIN" }, false)).toBe(
      NEEDS_FULL_AUTH
    );
  });

  it("defers to the full auth() when the token is missing or incomplete", () => {
    expect(proxySessionFromToken(null, false)).toBe(NEEDS_FULL_AUTH);
    expect(proxySessionFromToken({ role: "STAFF", tenantId: "t" }, false)).toBe(NEEDS_FULL_AUTH);
    expect(proxySessionFromToken({ id: "u", tenantId: "t" }, false)).toBe(NEEDS_FULL_AUTH);
  });
});

describe("readProxySession", () => {
  const original = process.env.AUTH_SECRET;
  beforeEach(() => {
    process.env.AUTH_SECRET = SECRET;
  });
  afterEach(() => {
    process.env.AUTH_SECRET = original;
  });

  it("decodes a real session cookie (https name)", async () => {
    const value = await encode({ token: member, secret: SECRET, salt: SECURE });
    const req = await requestWith({ [SECURE]: value });
    expect(await readProxySession(req, [SECURE])).toEqual({
      user: { role: "BOARD_MEMBER", tenantId: "tenant-1", tenantSlug: "district" },
    });
  });

  it("decodes a real session cookie (http name)", async () => {
    const value = await encode({ token: member, secret: SECRET, salt: INSECURE });
    const req = await requestWith({ [INSECURE]: value });
    expect(await readProxySession(req, [INSECURE])).toMatchObject({
      user: { role: "BOARD_MEMBER" },
    });
  });

  it("rejects a token sealed with another secret", async () => {
    const value = await encode({ token: member, secret: "some-other-secret-0123456789abc", salt: SECURE });
    const req = await requestWith({ [SECURE]: value });
    expect(await readProxySession(req, [SECURE])).toBe(NEEDS_FULL_AUTH);
  });

  it("rejects an expired token", async () => {
    const value = await encode({ token: member, secret: SECRET, salt: SECURE, maxAge: -60 });
    const req = await requestWith({ [SECURE]: value });
    expect(await readProxySession(req, [SECURE])).toBe(NEEDS_FULL_AUTH);
  });

  it("rejects garbage", async () => {
    const req = await requestWith({ [SECURE]: "not-a-jwe" });
    expect(await readProxySession(req, [SECURE])).toBe(NEEDS_FULL_AUTH);
  });

  it("defers to the full auth() whenever the impersonation cookie is present", async () => {
    const value = await encode({ token: member, secret: SECRET, salt: SECURE });
    const req = await requestWith({ [SECURE]: value, [IMPERSONATION_COOKIE]: "x" });
    expect(await readProxySession(req, [SECURE, IMPERSONATION_COOKIE])).toBe(NEEDS_FULL_AUTH);
  });

  it("defers to the full auth() when AUTH_SECRET is unset", async () => {
    const value = await encode({ token: member, secret: SECRET, salt: SECURE });
    delete process.env.AUTH_SECRET;
    const req = await requestWith({ [SECURE]: value });
    expect(await readProxySession(req, [SECURE])).toBe(NEEDS_FULL_AUTH);
  });
});
