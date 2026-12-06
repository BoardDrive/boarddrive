import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// ADMIN may rearrange items (an item edit, which ADMIN may make on any item)
// but not sections (meeting structure, SUPERUSER-only). The route used to be
// SUPERUSER-only outright, so an ADMIN's item drag was refused and rolled back.

const mocks = vi.hoisted(() => ({
  role: "ADMIN" as string,
  sections: [] as { id: string; isPrivate: boolean }[],
  renumberMeetingSections: vi.fn(async () => []),
  renumberSectionItems: vi.fn(async () => []),
}));

vi.mock("@/lib/api-auth", () => ({
  requireRole: vi.fn(async (...roles: string[]) =>
    mocks.role === "PLATFORM_ADMIN" || roles.includes(mocks.role)
      ? { user: { id: "user-1", role: mocks.role } }
      : { response: new Response(null, { status: 403 }) }
  ),
}));
vi.mock("@/lib/db/agenda-renumber", () => ({
  renumberMeetingSections: mocks.renumberMeetingSections,
  renumberSectionItems: mocks.renumberSectionItems,
}));
vi.mock("@/lib/db/tenant-db", () => {
  const db = {
    query: {
      meetings: { findFirst: async () => ({ id: "m1", status: "DRAFT" }) },
      sections: { findMany: async () => mocks.sections },
    },
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  return { getTenantDb: vi.fn(async () => db) };
});

import { PUT } from "./route";

function put(order: unknown) {
  return PUT(
    new NextRequest("http://localhost/api/meetings/m1/sections/reorder", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ order }),
    }),
    { params: Promise.resolve({ id: "m1" }) }
  );
}

describe("PUT /api/meetings/[id]/sections/reorder roles", () => {
  beforeEach(() => {
    mocks.role = "ADMIN";
    mocks.sections = [
      { id: "s1", isPrivate: false },
      { id: "s2", isPrivate: true },
    ];
    mocks.renumberMeetingSections.mockClear();
    mocks.renumberSectionItems.mockClear();
  });

  it("lets ADMIN reorder the items of one section", async () => {
    const res = await put([{ id: "s2", sortOrder: 2, items: [{ id: "b" }, { id: "a" }] }]);
    expect(res.status).toBe(200);
    expect(mocks.renumberSectionItems).toHaveBeenCalledWith(expect.anything(), "s2", ["b", "a"]);
  });

  it("lets ADMIN reorder items on a one-section agenda (payload names every section)", async () => {
    mocks.sections = [{ id: "s1", isPrivate: false }];
    const res = await put([{ id: "s1", sortOrder: 1, items: [{ id: "b" }, { id: "a" }] }]);
    expect(res.status).toBe(200);
  });

  it("refuses ADMIN a change to the section order", async () => {
    const res = await put([
      { id: "s2", sortOrder: 1 },
      { id: "s1", sortOrder: 2 },
    ]);
    expect(res.status).toBe(403);
    expect(mocks.renumberMeetingSections).not.toHaveBeenCalled();
  });

  it("lets SUPERUSER change the section order", async () => {
    mocks.role = "SUPERUSER";
    const res = await put([
      { id: "s2", sortOrder: 1 },
      { id: "s1", sortOrder: 2 },
    ]);
    expect(res.status).toBe(200);
    expect(mocks.renumberMeetingSections).toHaveBeenCalledWith(expect.anything(), "m1", ["s2", "s1"]);
  });

  it("still refuses STAFF", async () => {
    mocks.role = "STAFF";
    const res = await put([{ id: "s1", sortOrder: 1, items: [{ id: "a" }] }]);
    expect(res.status).toBe(403);
  });
});
