import { beforeEach, describe, expect, it, vi } from "vitest";

const tenantById = vi.fn();
const tokenRow = vi.fn();
const userRow = vi.fn();
const update = vi.fn();

vi.mock("@/lib/tenant", () => ({ getTenantById: (id: string) => tenantById(id) }));
vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async () => ({
    query: {
      mcpTokens: { findFirst: () => tokenRow() },
      users: { findFirst: () => userRow() },
    },
    update: () => ({ set: () => ({ where: async () => update() }) }),
  }),
}));

import { hashMcpSecret, mintMcpSecret, parseMcpSecret, resolveMcpToken } from "./tokens";

const TENANT = "0f8b5f8e-1c2d-4e3f-9a0b-123456789abc";

describe("mintMcpSecret / parseMcpSecret", () => {
  it("round-trips the district and hashes the whole secret", () => {
    const t = mintMcpSecret("access", TENANT);
    expect(t.value).toMatch(/^bdmcp_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/);
    expect(parseMcpSecret("access", t.value)).toEqual({ tenantId: TENANT });
    expect(t.hash).toBe(hashMcpSecret(t.value));
  });

  it("mints a different secret every time", () => {
    expect(mintMcpSecret("access", TENANT).value).not.toBe(mintMcpSecret("access", TENANT).value);
  });

  it("will not read one kind of secret as another", () => {
    const refresh = mintMcpSecret("refresh", TENANT).value;
    const code = mintMcpSecret("code", TENANT).value;
    expect(parseMcpSecret("access", refresh)).toBeNull();
    expect(parseMcpSecret("access", code)).toBeNull();
    expect(parseMcpSecret("refresh", code)).toBeNull();
    expect(parseMcpSecret("refresh", refresh)).toEqual({ tenantId: TENANT });
  });

  it("refuses malformed secrets", () => {
    expect(parseMcpSecret("access", undefined)).toBeNull();
    expect(parseMcpSecret("access", "bdmcp_short_x")).toBeNull();
    expect(parseMcpSecret("access", `bdmcp_${"g".repeat(32)}_${"a".repeat(43)}`)).toBeNull();
  });

  it("refuses a tenant id that is not a UUID", () => {
    expect(() => mintMcpSecret("access", "board")).toThrow();
  });
});

describe("resolveMcpToken", () => {
  const minted = mintMcpSecret("access", TENANT);
  const liveRow = { id: "tok-1", userId: "u1", lastUsedAt: new Date(), revokedAt: null };

  beforeEach(() => {
    tenantById.mockReset().mockResolvedValue({ id: TENANT, slug: "board", plan: "PRO", status: "ACTIVE" });
    tokenRow.mockReset().mockResolvedValue(liveRow);
    userRow.mockReset().mockResolvedValue({ id: "u1", email: "m@x.org", name: "Member", role: "BOARD_MEMBER" });
    update.mockReset();
  });

  it("resolves a live token to its user and district", async () => {
    const caller = await resolveMcpToken(minted.value);
    expect(caller).toMatchObject({ tenantId: TENANT, tenantSlug: "board", tokenId: "tok-1", user: { id: "u1", role: "BOARD_MEMBER" } });
    expect(tenantById).toHaveBeenCalledWith(TENANT);
  });

  it("refuses an unknown or revoked token", async () => {
    tokenRow.mockResolvedValue(undefined);
    expect(await resolveMcpToken(minted.value)).toBeNull();
  });

  it("refuses a suspended or missing district", async () => {
    tenantById.mockResolvedValue({ id: TENANT, slug: "board", plan: "PRO", status: "SUSPENDED" });
    expect(await resolveMcpToken(minted.value)).toBeNull();
    tenantById.mockResolvedValue(null);
    expect(await resolveMcpToken(minted.value)).toBeNull();
  });

  it("refuses a user who was removed or moved out of the connector audience", async () => {
    userRow.mockResolvedValue(undefined);
    expect(await resolveMcpToken(minted.value)).toBeNull();
    for (const role of ["STAFF", "READER", "PUBLIC"]) {
      userRow.mockResolvedValue({ id: "u1", email: "m@x.org", name: "M", role });
      expect(await resolveMcpToken(minted.value)).toBeNull();
    }
  });

  it("throttles the lastUsedAt write", async () => {
    await resolveMcpToken(minted.value);
    expect(update).not.toHaveBeenCalled();
    tokenRow.mockResolvedValue({ ...liveRow, lastUsedAt: new Date(Date.now() - 10 * 60 * 1000) });
    await resolveMcpToken(minted.value);
    expect(update).toHaveBeenCalledOnce();
  });

  it("never looks anything up for a malformed token", async () => {
    expect(await resolveMcpToken("Bearer nonsense")).toBeNull();
    expect(tenantById).not.toHaveBeenCalled();
  });
});
