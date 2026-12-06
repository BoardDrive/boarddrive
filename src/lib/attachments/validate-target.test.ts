import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * validateAttachmentTarget reads the meeting, section and item together; the
 * chain is only valid when all three are found, and the first missing link
 * still decides the answer.
 */
const { rows } = vi.hoisted(() => ({
  rows: {
    meeting: undefined as unknown,
    section: undefined as unknown,
    item: undefined as unknown,
  },
}));

vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async () => ({
    query: {
      meetings: { findFirst: async () => rows.meeting },
      sections: { findFirst: async () => rows.section },
      agendaItems: { findFirst: async () => rows.item },
    },
  }),
}));

const { validateAttachmentTarget } = await import("./validate-target");

const admin = { id: "u1", role: "SUPERUSER" } as never;
const staff = { id: "u2", role: "STAFF" } as never;

async function answer(user = admin) {
  const out = await validateAttachmentTarget(user, "m1", "s1", "i1");
  if ("response" in out) return { status: out.response.status, error: (await out.response.json()).error };
  return { ok: true };
}

beforeEach(() => {
  rows.meeting = { id: "m1" };
  rows.section = { id: "s1", isPrivate: false };
  rows.item = { id: "i1", createdBy: "u1" };
});

describe("validateAttachmentTarget", () => {
  it("accepts a complete chain", async () => {
    expect(await answer()).toEqual({ ok: true });
  });

  it("names the first missing link, meeting before section before item", async () => {
    rows.meeting = undefined;
    rows.section = undefined;
    rows.item = undefined;
    expect(await answer()).toEqual({ status: 404, error: "Meeting not found" });
    rows.meeting = { id: "m1" };
    expect(await answer()).toEqual({ status: 404, error: "Section not found" });
    rows.section = { id: "s1", isPrivate: false };
    expect(await answer()).toEqual({ status: 404, error: "Item not found" });
  });

  it("refuses a caller who may not attach to the item", async () => {
    rows.item = { id: "i1", createdBy: "someone-else" };
    expect(await answer(staff)).toEqual({ status: 403, error: "Insufficient permissions" });
  });
});
