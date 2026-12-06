import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Changing your own password needs the current one, counts wrong guesses
// toward the sign-in lockout, and ends every existing session.

const mocks = vi.hoisted(() => ({
  row: { id: "u1", email: "a@x.org", passwordHash: "hash:old password here" as string | null, mustChangePassword: true },
  impersonating: false,
  updates: [] as Record<string, unknown>[],
  failures: 0,
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/api-auth", () => ({
  requireAuth: vi.fn(async () => ({
    user: { id: "u1", role: "BOARD_MEMBER", tenantId: "t1", name: "", email: "a@x.org" },
  })),
}));
vi.mock("@/lib/auth", () => ({
  auth: async () => ({ user: mocks.impersonating ? { impersonator: { id: "su" } } : {} }),
}));
vi.mock("@/lib/membership-cache", () => ({ evictCachedMembership: () => {} }));
vi.mock("@/lib/login-rate-limit", () => ({
  clientIpFromHeaders: () => "1.2.3.4",
  loginRateLimitKey: (ip: string, e: string) => `${ip}:${e}`,
  isLoginLocked: () => mocks.failures >= 8,
  recordLoginFailure: () => { mocks.failures++; },
  clearLoginFailures: () => { mocks.failures = 0; },
}));
vi.mock("@/lib/passwords-server", () => ({
  hashNewPassword: async (p: string) => `hash:${p}`,
  passwordMatches: async (p: string, h: string) => h === `hash:${p}`,
}));
vi.mock("@/lib/db/tenant-db", () => {
  const db = {
    query: { users: { findFirst: async () => mocks.row } },
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => { mocks.updates.push(values); },
      }),
    }),
  };
  return { getTenantDb: vi.fn(async () => db) };
});

import { GET, PUT } from "./route";

function put(body: unknown) {
  return PUT(
    new NextRequest("http://localhost/api/account/password", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

describe("/api/account/password", () => {
  beforeEach(() => {
    mocks.row = { id: "u1", email: "a@x.org", passwordHash: "hash:old password here", mustChangePassword: true };
    mocks.impersonating = false;
    mocks.updates = [];
    mocks.failures = 0;
  });

  it("reports whether you have a password and must change it", async () => {
    expect(await (await GET()).json()).toEqual({ hasPassword: true, mustChange: true });
    mocks.row.passwordHash = null;
    expect(await (await GET()).json()).toEqual({ hasPassword: false, mustChange: false });
  });

  it("changes it with the current password and ends old sessions", async () => {
    const res = await put({ currentPassword: "old password here", newPassword: "a brand new password" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, email: "a@x.org" });
    const set = mocks.updates[0];
    expect(set.passwordHash).toBe("hash:a brand new password");
    expect(set.mustChangePassword).toBe(false);
    expect(set.passwordChangedAt).toBeInstanceOf(Date);
  });

  it("refuses a wrong current password and counts it", async () => {
    const res = await put({ currentPassword: "not it at all", newPassword: "a brand new password" });
    expect(res.status).toBe(400);
    expect(mocks.failures).toBe(1);
    expect(mocks.updates).toHaveLength(0);
  });

  it("stops after the sign-in lockout trips", async () => {
    mocks.failures = 8;
    const res = await put({ currentPassword: "old password here", newPassword: "a brand new password" });
    expect(res.status).toBe(429);
  });

  it("refuses an account without a password, a weak one, or the same one", async () => {
    expect((await put({ currentPassword: "old password here", newPassword: "short" })).status).toBe(400);
    expect((await put({ currentPassword: "old password here", newPassword: "old password here" })).status).toBe(400);
    mocks.row.passwordHash = null;
    expect((await put({ currentPassword: "x", newPassword: "a brand new password" })).status).toBe(400);
    expect(mocks.updates).toHaveLength(0);
  });

  it("refuses during impersonation", async () => {
    mocks.impersonating = true;
    const res = await put({ currentPassword: "old password here", newPassword: "a brand new password" });
    expect(res.status).toBe(403);
  });
});
