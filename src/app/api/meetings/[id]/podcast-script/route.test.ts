import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The podcast script is the episode's full text. A board member may read it on
// the same terms as the audio (GET …/podcast-audio): published, shared with the
// board by an admin, and inside the board's week-long window. The route used to
// check only "published", so a board member could read an episode the admin
// had not released to them.

const mocks = vi.hoisted(() => ({
  role: "BOARD_MEMBER" as string,
  meeting: null as null | {
    id: string;
    status: string;
    podcastScript: string | null;
    date: string;
    podcastAudioVisibleToBoard: boolean;
  },
}));

vi.mock("@/lib/api-auth", () => ({
  requireRole: vi.fn(async (...roles: string[]) =>
    roles.includes(mocks.role)
      ? { user: { id: "user-1", role: mocks.role } }
      : { response: new Response(null, { status: 403 }) }
  ),
}));
vi.mock("@/lib/features-server", () => ({ requireFeature: vi.fn(async () => null) }));
vi.mock("@/lib/tenant", () => ({ getTenantId: vi.fn(async () => "t1") }));
vi.mock("@/lib/ai-quota", () => ({ requireAiQuota: vi.fn(async () => null) }));
vi.mock("@/lib/ai-privacy", () => ({ aiActorFor: vi.fn(() => ({ kind: "user", id: "user-1" })) }));
vi.mock("@/ee", () => ({ podcastScriptWorkflow: vi.fn() }));
vi.mock("workflow/api", () => ({ start: vi.fn() }));
vi.mock("@/lib/db/tenant-db", () => {
  const db = {
    query: {
      meetings: { findFirst: async () => mocks.meeting },
      jobs: { findFirst: async () => null },
    },
  };
  return { getTenantDb: vi.fn(async () => db) };
});

import { GET } from "./route";

const SCRIPT = JSON.stringify({ lines: [{ speaker: "A", text: "Welcome." }] });

function isoDaysFromToday(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function get() {
  return GET(new NextRequest("http://localhost/api/meetings/m1/podcast-script"), {
    params: Promise.resolve({ id: "m1" }),
  });
}

describe("GET /api/meetings/[id]/podcast-script board access", () => {
  beforeEach(() => {
    mocks.role = "BOARD_MEMBER";
    mocks.meeting = {
      id: "m1",
      status: "PUBLISHED",
      podcastScript: SCRIPT,
      date: isoDaysFromToday(1),
      podcastAudioVisibleToBoard: true,
    };
  });

  it("serves a board member a published, shared episode inside the window", async () => {
    const res = await get();
    expect(res.status).toBe(200);
  });

  it("hides an episode the admin has not shared with the board", async () => {
    mocks.meeting!.podcastAudioVisibleToBoard = false;
    expect((await get()).status).toBe(404);
    mocks.role = "BOARD_PRESIDENT";
    expect((await get()).status).toBe(404);
  });

  it("hides the episode once the board's week after the meeting has passed", async () => {
    mocks.meeting!.date = isoDaysFromToday(-30);
    expect((await get()).status).toBe(404);
  });

  it("hides an unpublished meeting's script from the board", async () => {
    mocks.meeting!.status = "REVIEW";
    expect((await get()).status).toBe(404);
  });

  it("still serves editors an unshared, unpublished or old script", async () => {
    mocks.meeting!.podcastAudioVisibleToBoard = false;
    mocks.meeting!.status = "DRAFT";
    mocks.meeting!.date = isoDaysFromToday(-30);
    for (const role of ["SUPERUSER", "ADMIN", "PLATFORM_ADMIN"]) {
      mocks.role = role;
      expect((await get()).status).toBe(200);
    }
  });

  it("refuses roles outside the reader list", async () => {
    for (const role of ["STAFF", "READER"]) {
      mocks.role = role;
      expect((await get()).status).toBe(403);
    }
  });
});
