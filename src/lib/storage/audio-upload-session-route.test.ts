import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /api/meetings/[id]/audio-upload-session — where a Minute Maker
 * recording goes.
 *
 * The destination follows where the district writes files TODAY, not whether
 * the meeting has a Drive folder. Deciding on the folder kept writing
 * recordings into Drive after a district disconnected it, and refused a
 * district that never connected Drive even though it had hosted storage.
 */

const { state } = vi.hoisted(() => ({
  state: {
    writesToDrive: false,
    hasStorage: true,
    driveSessions: 0,
    presignCalls: [] as { key: string; opts: { contentType: string; contentLength: number } }[],
  },
}));

vi.mock("@/lib/api-auth", () => ({
  requireRole: async () => ({ user: { id: "u1", role: "SUPERUSER" } }),
}));
vi.mock("@/lib/features-server", () => ({ requireFeature: async () => null }));
vi.mock("@/lib/tenant", () => ({ getTenantId: async () => "t1" }));
vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async () => ({
    query: {
      meetings: {
        findFirst: async () => ({
          id: "m1",
          // A folder from the district's Drive era: must not decide anything.
          driveFolderId: "old-drive-folder",
          date: "2026-10-01",
          title: "Regular Meeting",
        }),
      },
    },
  }),
}));
vi.mock("@/lib/storage/writes-to", () => ({
  driveWritesEnabled: async () => state.writesToDrive,
}));
vi.mock("@/lib/google/drive-credential", () => ({
  credentialForTenant: async () => ({ kind: "platform" }),
}));
vi.mock("@/lib/google/drive", () => ({
  resolveMeetingDraftFolder: async () => "old-drive-folder",
  createResumableUploadSession: async () => {
    state.driveSessions += 1;
    return { sessionUri: "https://www.googleapis.com/upload/drive/v3/files?upload_id=x" };
  },
}));
vi.mock("@/lib/storage/tenant-store", () => ({
  tenantHostedStorageAvailable: async () => state.hasStorage,
  tenantStore: async () => ({
    presignPut: async (key: string, opts: { contentType: string; contentLength: number }) => {
      state.presignCalls.push({ key, opts });
      return `https://br-x.storage.aws.neon.tech/files/${key}?X-Amz-Signature=sig`;
    },
  }),
}));

function post(body: unknown) {
  return new Request("http://localhost/api/meetings/m1/audio-upload-session", {
    method: "POST",
    headers: { "Content-Type": "application/json", origin: "http://localhost" },
    body: JSON.stringify(body),
  }) as unknown as import("next/server").NextRequest;
}

const recording = { fileName: "meeting.m4a", mimeType: "audio/mp4", size: 150 * 1024 * 1024 };
const params = { params: Promise.resolve({ id: "m1" }) };

beforeEach(() => {
  state.writesToDrive = false;
  state.hasStorage = true;
  state.driveSessions = 0;
  state.presignCalls = [];
});

describe("POST /api/meetings/[id]/audio-upload-session", () => {
  it("presigns into hosted storage when the district writes there, even with an old Drive folder", async () => {
    const { POST } = await import("@/app/api/meetings/[id]/audio-upload-session/route");
    const res = await POST(post(recording), params);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.target).toBe("hosted");
    expect(json.pathname).toMatch(/^tenants\/t1\/incoming\/minutes-audio\/m1\/[^/]+\/meeting\.m4a$/);
    expect(state.driveSessions).toBe(0);
    expect(state.presignCalls).toHaveLength(1);
    expect(state.presignCalls[0].opts).toMatchObject({
      contentType: "audio/mp4",
      contentLength: recording.size,
    });
  });

  it("opens a Drive session when the district writes to Drive", async () => {
    state.writesToDrive = true;
    const { POST } = await import("@/app/api/meetings/[id]/audio-upload-session/route");
    const res = await POST(post(recording), params);
    expect(res.status).toBe(200);
    expect((await res.json()).target).toBe("drive");
    expect(state.driveSessions).toBe(1);
    expect(state.presignCalls).toHaveLength(0);
  });

  it("says so when the district has neither Drive writes nor hosted storage", async () => {
    state.hasStorage = false;
    const { POST } = await import("@/app/api/meetings/[id]/audio-upload-session/route");
    const res = await POST(post(recording), params);
    expect(res.status).toBe(409);
    expect(state.driveSessions).toBe(0);
  });

  it("requires a size for a hosted upload, since the PUT signs Content-Length", async () => {
    const { POST } = await import("@/app/api/meetings/[id]/audio-upload-session/route");
    const res = await POST(post({ fileName: "a.m4a", mimeType: "audio/mp4" }), params);
    expect(res.status).toBe(400);
  });

  it("refuses a recording over the cap", async () => {
    const { POST } = await import("@/app/api/meetings/[id]/audio-upload-session/route");
    const res = await POST(post({ ...recording, size: 2 * 1024 * 1024 * 1024 + 1 }), params);
    expect(res.status).toBe(413);
  });
});
