import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * loadCallBriefingAgenda: one build per live call, shared by its tool calls.
 * The meeting lookup is the first read loadBriefingAgenda makes; a missing
 * meeting returns null before any redaction, which is enough to count builds.
 */
const { reads } = vi.hoisted(() => ({ reads: { count: 0 } }));

vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async () => ({
    query: {
      meetings: {
        findFirst: async () => {
          reads.count++;
          await new Promise((r) => setTimeout(r, 5));
          return undefined;
        },
      },
      users: { findFirst: async () => ({ role: "BOARD_MEMBER" }) },
    },
  }),
}));

const { loadCallBriefingAgenda } = await import("./briefing");

beforeEach(() => {
  reads.count = 0;
});

describe("loadCallBriefingAgenda", () => {
  it("shares one build between concurrent tool calls on the same call", async () => {
    const results = await Promise.all([
      loadCallBriefingAgenda("call-1", "t1", "m1", "u1"),
      loadCallBriefingAgenda("call-1", "t1", "m1", "u1"),
      loadCallBriefingAgenda("call-1", "t1", "m1", "u1"),
    ]);
    expect(results).toEqual([null, null, null]);
    expect(reads.count).toBe(1);
  });

  it("does not keep a missing meeting, so the next tool call asks again", async () => {
    await loadCallBriefingAgenda("call-2", "t1", "m1", "u1");
    await new Promise((r) => setTimeout(r, 0));
    await loadCallBriefingAgenda("call-2", "t1", "m1", "u1");
    expect(reads.count).toBe(2);
  });

  it("never shares a build between two calls", async () => {
    await Promise.all([
      loadCallBriefingAgenda("call-3", "t1", "m1", "u1"),
      loadCallBriefingAgenda("call-4", "t1", "m1", "u2"),
    ]);
    expect(reads.count).toBe(2);
  });
});
