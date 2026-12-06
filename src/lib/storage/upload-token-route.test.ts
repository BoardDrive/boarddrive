import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

/**
 * POST /api/storage/upload-token — the only thing that lets a browser write
 * into a district's bucket.
 *
 * The property that matters most: the SERVER picks the object key. A plain S3
 * PUT overwrites whatever is there, so if the caller could name the key it
 * could replace an existing attachment — on a published agenda, part of public
 * notice. Blob prevented that with allowOverwrite:false; here it is prevented
 * by never signing a key the caller chose.
 */

const { state } = vi.hoisted(() => ({
  state: {
    hasStorage: true,
    targetDenied: false,
    presignCalls: [] as { key: string; opts: { contentType: string; contentLength: number } }[],
  },
}));

vi.mock("@/lib/api-auth", () => ({
  requireAuth: async () => ({ user: { id: "u1", role: "SUPERUSER" } }),
}));
vi.mock("@/lib/features-server", () => ({ requireFeature: async () => null }));
vi.mock("@/lib/tenant", () => ({ getTenantId: async () => "t1" }));
vi.mock("@/lib/policies/guard", () => ({ requirePolicyAdmin: async () => ({ ctx: {} }) }));
vi.mock("@/lib/api-helpers", () => ({ requireMeetingAccess: async () => ({ user: {}, meeting: {} }) }));
vi.mock("@/lib/attachments/validate-target", () => ({
  validateAttachmentTarget: async () =>
    state.targetDenied
      ? { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) }
      : { meeting: {}, section: {}, item: {} },
}));
vi.mock("@/lib/storage/tenant-store", () => ({
  tenantHostedStorageAvailable: async () => state.hasStorage,
  tenantStore: async () => ({
    presignPut: async (key: string, opts: { contentType: string; contentLength: number }) => {
      state.presignCalls.push({ key, opts });
      return `https://br-x.storage.c-1.us-east-1.aws.neon.tech/files/${key}?X-Amz-Signature=sig`;
    },
  }),
}));

function post(body: unknown) {
  return new Request("http://localhost/api/storage/upload-token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as unknown as import("next/server").NextRequest;
}

const attachment = {
  kind: "attachment",
  meetingId: "m1",
  sectionId: "s1",
  itemId: "i1",
  fileName: "packet.pdf",
  contentType: "application/pdf",
  size: 1234,
};

beforeEach(() => {
  state.hasStorage = true;
  state.targetDenied = false;
  state.presignCalls = [];
});

describe("POST /api/storage/upload-token", () => {
  it("signs a fresh server-chosen key under the item, ignoring any pathname the caller sends", async () => {
    const { POST } = await import("@/app/api/storage/upload-token/route");
    const existing = "tenants/t1/incoming/attachments/m1/s1/i1/existing-upload/packet.pdf";
    const res = await POST(post({ ...attachment, pathname: existing }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { pathname: string; url: string; headers: Record<string, string> };

    expect(json.pathname).toMatch(/^tenants\/t1\/incoming\/attachments\/m1\/s1\/i1\/[0-9a-f-]{36}\/packet\.pdf$/);
    expect(json.pathname).not.toBe(existing);
    expect(state.presignCalls[0].key).toBe(json.pathname);
    expect(json.headers).toEqual({ "Content-Type": "application/pdf" });
  });

  it("gives two uploads of the same file two different keys", async () => {
    const { POST } = await import("@/app/api/storage/upload-token/route");
    const a = (await (await POST(post(attachment))).json()) as { pathname: string };
    const b = (await (await POST(post(attachment))).json()) as { pathname: string };
    expect(a.pathname).not.toBe(b.pathname);
  });

  it("signs the declared size, so the browser cannot send more bytes than it declared", async () => {
    const { POST } = await import("@/app/api/storage/upload-token/route");
    await POST(post(attachment));
    expect(state.presignCalls[0].opts).toMatchObject({ contentType: "application/pdf", contentLength: 1234 });
  });

  it("refuses an upload over the cap before signing anything", async () => {
    const { POST } = await import("@/app/api/storage/upload-token/route");
    const res = await POST(post({ ...attachment, size: 101 * 1024 * 1024 }));
    expect(res.status).toBe(413);
    expect(state.presignCalls).toHaveLength(0);
  });

  it("answers 503 for a district with no hosted storage", async () => {
    const { POST } = await import("@/app/api/storage/upload-token/route");
    state.hasStorage = false;
    const res = await POST(post(attachment));
    expect(res.status).toBe(503);
    expect(state.presignCalls).toHaveLength(0);
  });

  it("stops at the item access check", async () => {
    const { POST } = await import("@/app/api/storage/upload-token/route");
    state.targetDenied = true;
    const res = await POST(post(attachment));
    expect(res.status).toBe(403);
    expect(state.presignCalls).toHaveLength(0);
  });

  it("puts a policy manual under the Library prefix", async () => {
    const { POST } = await import("@/app/api/storage/upload-token/route");
    const res = await POST(post({ kind: "policies", fileName: "manual.pdf", contentType: "application/pdf", size: 10 }));
    const json = (await res.json()) as { pathname: string };
    expect(json.pathname).toMatch(/^tenants\/t1\/incoming\/policies\/[0-9a-f-]{36}\/manual\.pdf$/);
  });

  it("rejects an unknown kind and a missing size", async () => {
    const { POST } = await import("@/app/api/storage/upload-token/route");
    expect((await POST(post({ ...attachment, kind: "other" }))).status).toBe(400);
    expect((await POST(post({ ...attachment, size: undefined }))).status).toBe(400);
  });
});

describe("GET /api/storage/upload-token (warm-up)", () => {
  it("answers 204 and signs nothing, with or without hosted storage", async () => {
    const { GET } = await import("@/app/api/storage/upload-token/route");
    expect((await GET()).status).toBe(204);
    state.hasStorage = false;
    expect((await GET()).status).toBe(204);
    expect(state.presignCalls).toHaveLength(0);
  });
});
