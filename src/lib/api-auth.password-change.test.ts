import { beforeEach, describe, expect, it, vi } from "vitest";

// A password change or reset ends every session that began before it, on a
// cache hit as well as a database read. An impersonation is not judged here.

const mocks = vi.hoisted(() => ({
  session: null as null | { user: Record<string, unknown> },
  row: null as null | Record<string, unknown>,
}));

vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  cache: <T,>(fn: T) => fn,
}));
vi.mock("./auth", () => ({ auth: async () => mocks.session }));
vi.mock("./tenant", () => ({
  getTenantId: async () => "t1",
  getTenantById: async () => ({ id: "t1", status: "ACTIVE" }),
}));
vi.mock("./cold-start", () => ({ coldMark: () => {} }));
vi.mock("./db/tenant-db", () => ({
  getTenantDb: async () => ({ query: { users: { findFirst: async () => mocks.row } } }),
}));

import { getAuthUser } from "./api-auth";
import { resetMembershipCache } from "./membership-cache";

const CHANGED = new Date("2026-12-01T12:00:00Z");

function sessionStarted(at: number | undefined, extra: Record<string, unknown> = {}) {
  mocks.session = { user: { id: "u1", tenantId: "t1", role: "BOARD_MEMBER", signedInAt: at, ...extra } };
}

describe("resolveAuth and password changes", () => {
  beforeEach(() => {
    resetMembershipCache();
    mocks.row = { id: "u1", name: "A", email: "a@x.org", role: "BOARD_MEMBER", passwordChangedAt: CHANGED };
  });

  it("refuses a session from before the change", async () => {
    sessionStarted(CHANGED.getTime() - 1);
    expect(await getAuthUser()).toBeNull();
  });

  it("refuses a token that never recorded its start", async () => {
    sessionStarted(undefined);
    expect(await getAuthUser()).toBeNull();
  });

  it("keeps a session from after it, and refuses an old one on a cache hit", async () => {
    sessionStarted(CHANGED.getTime() + 1);
    const user = await getAuthUser();
    expect(user).toMatchObject({ id: "u1", role: "BOARD_MEMBER", tenantId: "t1" });
    expect(user).not.toHaveProperty("passwordChangedAt");
    sessionStarted(CHANGED.getTime() - 1); // same user, membership now cached
    expect(await getAuthUser()).toBeNull();
  });

  it("leaves accounts whose password never changed alone", async () => {
    mocks.row = { ...mocks.row, passwordChangedAt: null };
    sessionStarted(undefined);
    expect(await getAuthUser()).not.toBeNull();
  });

  it("does not judge an impersonation by the target's password", async () => {
    sessionStarted(CHANGED.getTime() - 1, { impersonator: { id: "su" } });
    expect(await getAuthUser()).not.toBeNull();
  });
});
