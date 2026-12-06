import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The stored meeting narrative is AI output about the whole meeting. It must
// follow the same rules as the summary PDF: no READER or STAFF, and the board
// only once an admin has shared AI summaries with it.

const mocks = vi.hoisted(() => ({
  role: "BOARD_MEMBER" as string,
  meeting: { id: "m1", status: "PUBLISHED", aiSummaryVisibleToBoard: true } as {
    id: string;
    status: string;
    aiSummaryVisibleToBoard: boolean;
  } | null,
  summaryLookups: [] as unknown[],
}));

vi.mock("@/lib/api-auth", () => ({
  requireRole: vi.fn(async (...roles: string[]) =>
    roles.includes(mocks.role)
      ? { user: { id: "user-1", role: mocks.role } }
      : { response: new Response(null, { status: 403 }) }
  ),
}));
vi.mock("@/lib/db/queries", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db/queries")>("@/lib/db/queries");
  return {
    hideAiForViewer: actual.hideAiForViewer,
    meetingHiddenFromViewer: actual.meetingHiddenFromViewer,
    getReviewPreviewAudience: vi.fn(async () => "board"),
  };
});
vi.mock("@/lib/db/tenant-db", () => {
  const db = {
    query: {
      meetings: { findFirst: async () => mocks.meeting },
      meetingSummaries: {
        findFirst: async (q: unknown) => {
          mocks.summaryLookups.push(q);
          return {
            id: "s1",
            meetingId: "m1",
            version: "PUBLIC",
            content: "narrative",
            generatedAt: new Date("2026-01-01T00:00:00Z"),
          };
        },
      },
    },
  };
  return { getTenantDb: vi.fn(async () => db) };
});

import { GET } from "./route";

function get(version = "PUBLIC") {
  return GET(new NextRequest(`http://localhost/api/meetings/m1/summary?version=${version}`), {
    params: Promise.resolve({ id: "m1" }),
  });
}

describe("GET /api/meetings/[id]/summary", () => {
  beforeEach(() => {
    mocks.role = "BOARD_MEMBER";
    mocks.meeting = { id: "m1", status: "PUBLISHED", aiSummaryVisibleToBoard: true };
    mocks.summaryLookups = [];
  });

  it("serves a shared summary to a board member", async () => {
    const res = await get();
    expect(res.status).toBe(200);
  });

  it("refuses READER", async () => {
    mocks.role = "READER";
    const res = await get();
    expect(res.status).toBe(403);
    expect(mocks.summaryLookups).toHaveLength(0);
  });

  it("refuses STAFF", async () => {
    mocks.role = "STAFF";
    const res = await get();
    expect(res.status).toBe(403);
    expect(mocks.summaryLookups).toHaveLength(0);
  });

  it("hides an unshared summary from the board", async () => {
    mocks.meeting = { id: "m1", status: "PUBLISHED", aiSummaryVisibleToBoard: false };
    for (const role of ["BOARD_MEMBER", "BOARD_PRESIDENT"]) {
      mocks.role = role;
      const res = await get("BOARD");
      expect(res.status).toBe(404);
    }
    expect(mocks.summaryLookups).toHaveLength(0);
  });

  it("still serves an unshared summary to admins", async () => {
    mocks.meeting = { id: "m1", status: "PUBLISHED", aiSummaryVisibleToBoard: false };
    mocks.role = "SUPERUSER";
    const res = await get("BOARD");
    expect(res.status).toBe(200);
  });

  it("keeps a DRAFT meeting from the board", async () => {
    mocks.meeting = { id: "m1", status: "DRAFT", aiSummaryVisibleToBoard: true };
    const res = await get();
    expect(res.status).toBe(404);
  });
});
