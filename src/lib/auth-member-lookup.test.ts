import { describe, expect, it, vi } from "vitest";
import type { Adapter, AdapterUser } from "@auth/core/adapters";
import type { TenantDatabase } from "./db/tenant-db";
import { tenantMemberByEmail, withMemberEmailLookup } from "./auth-member-lookup";

const member = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "member@district.org",
  secondaryEmail: "member@gmail.com",
  name: "Pat Member",
  emailVerified: null,
} as unknown as AdapterUser;

function fakeDb(results: (AdapterUser | undefined)[]) {
  const findFirst = vi.fn(async () => results.shift());
  return { db: { query: { users: { findFirst } } } as unknown as TenantDatabase, findFirst };
}

describe("tenantMemberByEmail", () => {
  it("returns the primary-address match without a second query", async () => {
    const { db, findFirst } = fakeDb([member]);
    await expect(tenantMemberByEmail(db)("member@district.org")).resolves.toBe(member);
    expect(findFirst).toHaveBeenCalledTimes(1);
  });

  it("falls back to the secondary address", async () => {
    const { db, findFirst } = fakeDb([undefined, member]);
    await expect(tenantMemberByEmail(db)("member@gmail.com")).resolves.toBe(member);
    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it("returns null when neither column matches", async () => {
    const { db } = fakeDb([undefined, undefined]);
    await expect(tenantMemberByEmail(db)("stranger@example.com")).resolves.toBeNull();
  });
});

describe("withMemberEmailLookup", () => {
  it("replaces getUserByEmail and keeps every other adapter method", async () => {
    const createUser = vi.fn();
    const base = {
      createUser,
      getUserByEmail: vi.fn(async () => null),
    } as unknown as Adapter;
    const lookup = vi.fn(async () => member);
    const adapter = withMemberEmailLookup(base, lookup);

    // A secondary address resolves to the existing member, so Auth.js's
    // handleLoginOrRegister never reaches createUser.
    await expect(adapter.getUserByEmail!(" Member@Gmail.com ")).resolves.toBe(member);
    expect(lookup).toHaveBeenCalledWith("member@gmail.com");
    expect(base.getUserByEmail).not.toHaveBeenCalled();
    expect(adapter.createUser).toBe(createUser);
  });
});
