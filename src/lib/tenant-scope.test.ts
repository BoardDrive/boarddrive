import { describe, expect, it, vi } from "vitest";

// No request, no headers, no session: the situation of a server action posted
// to a district page by a signed-out visitor.
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => {
    throw new Error("no request context");
  }),
}));
vi.mock("./deployment", () => ({ isMultiTenant: () => true }));
vi.mock("./auth", () => ({ auth: vi.fn(async () => null) }));
vi.mock("./db/control", () => ({ getControlDb: vi.fn() }));

import { getTenantContext } from "./tenant";
import { runWithTenantContext } from "./tenant-scope";

const ctx = { id: "tenant-1", plan: "CORE" as const, slug: "example" };

describe("runWithTenantContext", () => {
  it("is what getTenantContext answers inside the scope", async () => {
    const seen = await runWithTenantContext(ctx, () => getTenantContext());
    expect(seen).toEqual(ctx);
  });

  it("does not leak outside the scope", async () => {
    await runWithTenantContext(ctx, async () => {});
    expect((await getTenantContext()).id).toBeNull();
  });
});
