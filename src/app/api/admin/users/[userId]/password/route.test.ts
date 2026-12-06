import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// A superuser sets someone's password from Settings → Users. Same ceiling as
// copying a sign-in link: never a peer superuser's, never your own here.

const mocks = vi.hoisted(() => ({
  actorRole: "SUPERUSER" as string,
  target: { id: "u2", role: "BOARD_MEMBER" } as { id: string; role: string } | null,
  updates: [] as Record<string, unknown>[],
  evicted: [] as string[],
}));

vi.mock("@/lib/api-auth", () => ({
  requireRole: vi.fn(async () => ({
    user: { id: "u1", role: mocks.actorRole, tenantId: "t1", name: "", email: "" },
  })),
}));
vi.mock("@/lib/membership-cache", () => ({
  evictCachedMembership: (_t: string, id: string) => mocks.evicted.push(id),
}));
vi.mock("@/lib/passwords-server", () => ({
  hashNewPassword: async (p: string) => `hash:${p}`,
}));
vi.mock("@/lib/db/tenant-db", () => {
  const db = {
    query: { users: { findFirst: async () => mocks.target } },
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => { mocks.updates.push(values); },
      }),
    }),
  };
  return { getTenantDb: vi.fn(async () => db) };
});

import { PUT } from "./route";

function put(userId: string, password: unknown) {
  return PUT(
    new NextRequest(`http://localhost/api/admin/users/${userId}/password`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    }),
    { params: Promise.resolve({ userId }) }
  );
}

describe("PUT /api/admin/users/[userId]/password", () => {
  beforeEach(() => {
    mocks.actorRole = "SUPERUSER";
    mocks.target = { id: "u2", role: "BOARD_MEMBER" };
    mocks.updates = [];
    mocks.evicted = [];
  });

  it("sets the password, asks for a new one at sign-in, and ends their sessions", async () => {
    const res = await put("u2", "a long enough password");
    expect(res.status).toBe(200);
    expect(mocks.updates).toHaveLength(1);
    const set = mocks.updates[0];
    expect(set.passwordHash).toBe("hash:a long enough password");
    expect(set.mustChangePassword).toBe(true);
    expect(set.passwordChangedAt).toBeInstanceOf(Date);
    expect(mocks.evicted).toEqual(["u2"]);
  });

  it("refuses a short password", async () => {
    const res = await put("u2", "short");
    expect(res.status).toBe(400);
    expect(mocks.updates).toHaveLength(0);
  });

  it("refuses a peer superuser's password", async () => {
    mocks.target = { id: "u2", role: "SUPERUSER" };
    const res = await put("u2", "a long enough password");
    expect(res.status).toBe(403);
    expect(mocks.updates).toHaveLength(0);
  });

  it("lets a platform admin set a superuser's", async () => {
    mocks.actorRole = "PLATFORM_ADMIN";
    mocks.target = { id: "u2", role: "SUPERUSER" };
    expect((await put("u2", "a long enough password")).status).toBe(200);
  });

  it("sends your own password to the account menu", async () => {
    const res = await put("u1", "a long enough password");
    expect(res.status).toBe(400);
    expect(mocks.updates).toHaveLength(0);
  });

  it("answers 404 for someone not in the district", async () => {
    mocks.target = null;
    expect((await put("u9", "a long enough password")).status).toBe(404);
  });
});
