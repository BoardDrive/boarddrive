import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Condensing dictated text is offered on two fields: the Private note (keeps
// every name, speaker's own voice) and the public Description (written for the
// public agenda). `target` picks which prompt runs, and only dictated text may
// be condensed into the Description — the item path there is generate-summary.

const mocks = vi.hoisted(() => ({
  summarizeDictation: vi.fn(async () => "Condensed text."),
  recordAiSend: vi.fn(async () => "row-1"),
}));

vi.mock("@/lib/api-auth", () => ({
  requireAuth: vi.fn(async () => ({ user: { id: "u1", role: "SUPERUSER", email: "a@b.c" } })),
}));
vi.mock("@/lib/features-server", () => ({ requireFeature: vi.fn(async () => null) }));
vi.mock("@/lib/ai-quota", () => ({ requireAiQuota: vi.fn(async () => null) }));
vi.mock("@/lib/api-helpers", () => ({ findMeeting: vi.fn(async () => ({ meeting: { id: "m1" } })) }));
vi.mock("@/lib/permissions", () => ({
  canEditItem: vi.fn(() => true),
  canOverrideAiConsent: vi.fn(() => true),
}));
vi.mock("@/lib/disclosure-log", () => ({ recordDisclosure: vi.fn(async () => "row-1") }));
vi.mock("@/lib/ai-privacy", () => ({
  recordAiSend: mocks.recordAiSend,
  stampAiSend: vi.fn(async () => {}),
}));
vi.mock("@/lib/board-context", () => ({ redactBoardItem: vi.fn() }));
vi.mock("@/ee", () => ({
  generateItemSummary: vi.fn(),
  summarizeDictation: mocks.summarizeDictation,
  trackAiDispatch: vi.fn(async (fn: () => Promise<unknown>) => fn()),
}));
vi.mock("@/lib/db/tenant-db", () => {
  const db = {
    query: {
      sections: { findFirst: async () => ({ id: "s1", isPrivate: false }) },
      agendaItems: {
        findFirst: async () => ({
          id: "i1",
          isPrivate: false,
          createdBy: "u1",
          recommendedActionType: "NONE",
          recommendedAction: "",
          attachments: [],
        }),
      },
    },
  };
  return { getTenantDb: vi.fn(async () => db) };
});

import { POST } from "./route";

function post(body: unknown) {
  return POST(
    new NextRequest("http://localhost/api/meetings/m1/sections/s1/items/i1/summarize-note", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "m1", sectionId: "s1", itemId: "i1" }) }
  );
}

describe("POST …/summarize-note target", () => {
  beforeEach(() => {
    mocks.summarizeDictation.mockClear();
    mocks.recordAiSend.mockClear();
  });

  it("defaults to the private note", async () => {
    const res = await post({ source: "dictation", transcript: "um the bus bid", targetWords: 50 });
    expect(res.status).toBe(200);
    expect(mocks.summarizeDictation).toHaveBeenCalledWith("um the bus bid", 50, "note");
    expect(mocks.recordAiSend).toHaveBeenCalledWith(
      expect.objectContaining({ detail: "Private note written from a dictated private note" })
    );
  });

  it("uses the public prompt for the description and logs it as such", async () => {
    const res = await post({
      source: "dictation",
      target: "description",
      transcript: "the board will review the bus bid",
      targetWords: 50,
    });
    expect(res.status).toBe(200);
    expect(mocks.summarizeDictation).toHaveBeenCalledWith(
      "the board will review the bus bid",
      50,
      "description"
    );
    expect(mocks.recordAiSend).toHaveBeenCalledWith(
      expect.objectContaining({ detail: "Description written from a dictated description" })
    );
    const json = await res.json();
    expect(json.data.html).toContain("Condensed text.");
  });

  it("refuses a non-dictation source for the description, before sending anything", async () => {
    for (const source of ["item", "note"]) {
      const res = await post({ source, target: "description", text: "x", targetWords: 50 });
      expect(res.status).toBe(400);
    }
    expect(mocks.summarizeDictation).not.toHaveBeenCalled();
    expect(mocks.recordAiSend).not.toHaveBeenCalled();
  });

  it("refuses an unknown target", async () => {
    const res = await post({ source: "dictation", target: "title", transcript: "x", targetWords: 50 });
    expect(res.status).toBe(400);
  });
});
