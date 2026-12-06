import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

// A district superuser sets up file storage from Settings → Files — on a
// district's own copy only; on the hosted product it is the platform's job.

const mocks = vi.hoisted(() => ({
  authed: true,
  singleProject: true,
  calls: [] as { tenantId: string; options: unknown }[],
  result: { ok: true } as { ok: true } | { ok: false; status: number; error: string },
}));

vi.mock("@/lib/api-auth", () => ({
  requireRole: vi.fn(async () =>
    mocks.authed
      ? { user: { id: "u1", role: "SUPERUSER", tenantId: "t1", name: "", email: "" } }
      : { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) }
  ),
}));
vi.mock("@/lib/tenant", () => ({ getTenantId: async () => "t1" }));
vi.mock("@/lib/db/single-project", () => ({ singleNeonProjectMode: () => mocks.singleProject }));
vi.mock("@/lib/storage/attach-hosted-storage", () => ({
  attachHostedStorage: async (tenantId: string, options: unknown) => {
    mocks.calls.push({ tenantId, options });
    return mocks.result;
  },
}));

import { POST } from "./route";

function post(body?: unknown) {
  return POST(
    new Request("http://x/api/admin/storage/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  );
}

beforeEach(() => {
  mocks.authed = true;
  mocks.singleProject = true;
  mocks.calls = [];
  mocks.result = { ok: true };
});

describe("POST /api/admin/storage/setup", () => {
  it("passes a pasted key to the same setup as the platform page, for this district", async () => {
    const res = await post({ neonApiKey: "napi_abc" });
    expect(res.status).toBe(200);
    expect(mocks.calls).toEqual([{ tenantId: "t1", options: { neonApiKey: "napi_abc" } }]);
  });

  it("sets up with a key already configured when none is sent", async () => {
    expect((await post()).status).toBe(200);
    expect(mocks.calls).toEqual([{ tenantId: "t1", options: {} }]);
  });

  it("refuses on the hosted product", async () => {
    mocks.singleProject = false;
    expect((await post({ neonApiKey: "napi_abc" })).status).toBe(403);
    expect(mocks.calls).toEqual([]);
  });

  it("refuses anyone below superuser", async () => {
    mocks.authed = false;
    expect((await post({ neonApiKey: "napi_abc" })).status).toBe(403);
    expect(mocks.calls).toEqual([]);
  });

  it("rejects a blank key, and passes setup's own refusal through", async () => {
    expect((await post({ neonApiKey: "  " })).status).toBe(400);
    mocks.result = { ok: false, status: 400, error: "This Neon API key can't see the Neon project" };
    const res = await post({ neonApiKey: "napi_other" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/can't see/);
  });
});
