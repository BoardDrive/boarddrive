import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  createMeetingDraftFolder: vi.fn(async () => undefined),
  driveWritesEnabled: vi.fn(async () => false),
}));

vi.mock("@/lib/api-auth", () => ({
  requireRole: vi.fn(async () => ({ user: { id: "user-1" } })),
}));
vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: vi.fn(async () => ({
    insert: () => ({
      values: (v: Record<string, unknown>) => ({
        returning: async () => [{ id: "meeting-1", ...v }],
      }),
    }),
  })),
}));
vi.mock("@/lib/tenant", () => ({
  getTenantId: vi.fn(async () => "tenant-1"),
  getTenantPlan: vi.fn(async () => "CORE"),
}));
vi.mock("@/lib/google/drive", () => ({
  createMeetingDraftFolder: mocks.createMeetingDraftFolder,
}));
vi.mock("@/lib/google/drive-credential", () => ({
  credentialForTenant: vi.fn(async () => ({})),
  PLATFORM_DRIVE: {},
}));
vi.mock("@/lib/storage/writes-to", () => ({
  driveWritesEnabled: mocks.driveWritesEnabled,
}));
vi.mock("@/lib/meeting-template-apply", () => ({
  applyTemplateToMeeting: vi.fn(async () => null),
}));

import { POST } from "./route";

function request() {
  return new NextRequest("http://localhost/api/meetings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "Example meeting",
      type: "REGULAR",
      date: "2030-01-15",
      time: "18:00",
      location: "Room 1",
    }),
  });
}

describe("POST /api/meetings draft Drive folder", () => {
  beforeEach(() => {
    mocks.createMeetingDraftFolder.mockClear();
    mocks.driveWritesEnabled.mockReset();
  });

  it("does not touch Drive for a district whose files are written to hosted storage", async () => {
    mocks.driveWritesEnabled.mockResolvedValue(false);
    const res = await POST(request());
    expect(res.status).toBe(201);
    expect(mocks.createMeetingDraftFolder).not.toHaveBeenCalled();
  });

  it("creates the draft folder for a district that writes to Drive", async () => {
    mocks.driveWritesEnabled.mockResolvedValue(true);
    const res = await POST(request());
    expect(res.status).toBe(201);
    expect(mocks.createMeetingDraftFolder).toHaveBeenCalledTimes(1);
  });
});
