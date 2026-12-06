import { beforeEach, describe, expect, it } from "vitest";
import { createApi } from "@/lib/api-client";
import { DEMO_API_PREFIX, DEMO_MEETING_ID, DEMO_SLUG } from "./constants";
import { handleDemoRequest } from "./api";
import {
  findMeeting,
  findSection,
  resetDemoState,
  sortedMeeting,
} from "./store";

/**
 * The demo's contract with the editor it borrows.
 *
 * The first test is the one that matters: every URL `createApi` can build must
 * be claimed by the demo's route table. The editor is the real one, so an
 * endpoint added to `api-client.ts` reaches the demo the day it ships — and
 * without this test it would reach it as a silent 404 that a visitor sees as
 * an agenda that won't save.
 */

const meetingId = DEMO_MEETING_ID;

function call(method: string, path: string, body: Record<string, unknown> | null = null) {
  return handleDemoRequest(method, path, body);
}

/** Every (method, path) `createApi` produces, collected by calling all of it. */
async function recordApiSurface(): Promise<{ method: string; path: string }[]> {
  const calls: { method: string; path: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      method: init?.method ?? "GET",
      path: url.startsWith(DEMO_API_PREFIX) ? url.slice(DEMO_API_PREFIX.length) : url,
    });
    return new Response(JSON.stringify({ data: {} }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof globalThis.fetch;

  try {
    const api = createApi(DEMO_SLUG);
    // Walk the api tree and invoke every method with placeholder arguments.
    // Only the URL and verb are under test; the arguments never reach a real
    // handler here.
    for (const group of Object.values(api) as Record<string, unknown>[]) {
      for (const fn of Object.values(group)) {
        if (typeof fn !== "function") continue;
        const args = Array.from({ length: fn.length }, () => "x");
        await (fn as (...a: unknown[]) => Promise<unknown>)(...args);
      }
    }
  } finally {
    globalThis.fetch = realFetch;
  }
  return calls;
}

describe("the demo answers everything the editor asks for", () => {
  beforeEach(() => {
    resetDemoState();
  });

  it("claims every endpoint createApi can build", async () => {
    const surface = await recordApiSurface();
    expect(surface.length).toBeGreaterThan(20);

    const unclaimed = surface.filter(
      ({ method, path }) => call(method, path, {}) === null,
    );
    expect(unclaimed).toEqual([]);
  });

  it("claims the endpoints the editors fetch directly", () => {
    const direct: [string, string][] = [
      ["GET", "config/public"],
      ["GET", "meeting-guide"],
      ["GET", "tenant/members"],
      ["GET", `meetings/${meetingId}/edit-data`],
      ["GET", `meetings/${meetingId}/minutes-file`],
      ["GET", `meetings/${meetingId}/minutes-status`],
      ["GET", `meetings/${meetingId}/ai-status`],
      ["GET", `meetings/${meetingId}/board-visits`],
      ["POST", `meetings/${meetingId}/move-to-draft`],
      ["POST", `meetings/${meetingId}/move-to-review`],
      ["POST", `meetings/${meetingId}/sections/x/generate-consent-action`],
      ["POST", "storage/upload-token"],
      ["GET", "attachments/demo-att-calendar/file"],
      ["GET", "attachments/demo-att-calendar/summary"],
    ];
    for (const [method, path] of direct) {
      expect(call(method, path), `${method} ${path}`).not.toBeNull();
    }
  });

  it("hydrates the item editor for a seeded item", () => {
    const meeting = sortedMeeting(findMeeting(meetingId));
    const section = meeting.sections.find((s) => s.items.length > 1)!;
    const item = section.items[1];

    const res = call("GET", `meetings/${meetingId}/items/${item.id}/edit-data`);
    const data = (res!.body as { data: Record<string, unknown> }).data;

    expect(res!.status).toBe(200);
    expect(data.sectionId).toBe(section.id);
    expect((data.item as { id: string }).id).toBe(item.id);
    // Upload and Drive are drawn (pressing one raises the demo notice), and the
    // Quality Review tab opens a canned sample.
    expect(data.hostedStorageConfigured).toBe(true);
    expect(data.driveUploadsEnabled).toBe(true);
    expect(data.qualityReviewAvailable).toBe(true);
  });

  it("answers the Quality Review tab with a sample that points at real items", () => {
    const meeting = sortedMeeting(findMeeting(meetingId));
    const itemIds = new Set(meeting.sections.flatMap((s) => s.items.map((i) => i.id)));

    const res = call("GET", `meetings/${meetingId}/feedback`);
    const data = (res!.body as { data: { content: { summary: string; findings: { scope: { itemId?: string } }[] } } }).data;

    expect(res!.status).toBe(200);
    expect(data.content.summary).toMatch(/^Sample review/);
    expect(data.content.findings.length).toBeGreaterThan(0);
    for (const f of data.content.findings) expect(itemIds.has(f.scope.itemId!)).toBe(true);
  });

  it("keeps a finding's acknowledgement for the visit and refuses a new review", () => {
    const patch = call("PATCH", `meetings/${meetingId}/feedback`, {
      key: "k1", title: "T", severity: "warning", action: "ignore",
    });
    expect((patch!.body as { acks: { key: string }[] }).acks.map((a) => a.key)).toEqual(["k1"]);
    const restore = call("PATCH", `meetings/${meetingId}/feedback`, { key: "k1", action: "restore" });
    expect((restore!.body as { acks: unknown[] }).acks).toEqual([]);

    expect(call("POST", `meetings/${meetingId}/feedback`, {})!.status).toBe(403);
  });

  it("seeds section and item titles with number/letter prefixes", () => {
    const meeting = sortedMeeting(findMeeting(meetingId));
    expect(meeting.sections[0].title).toMatch(/^1\.\s/);
    const withItems = meeting.sections.find((s) => s.items.length > 1)!;
    expect(withItems.items[0].title).toMatch(/^A\.\s/);
    expect(withItems.items[1].title).toMatch(/^B\.\s/);
  });

  it("refuses what it cannot do, in a shape the client already understands", () => {
    for (const path of [
      `meetings/${meetingId}/publish`,
      `meetings/${meetingId}/agenda-pdf`,
      `meetings/${meetingId}/packet`,
      "storage/upload-token",
    ]) {
      const res = call("POST", path)!;
      expect(res.status).toBe(403);
      expect((res.body as { code: string }).code).toBe("demo-locked");
      expect((res.body as { upgradeUrl: string }).upgradeUrl).toBe("/signup");
    }
  });

  it("claims the unprefixed calls a few components make", () => {
    // These leave the browser as bare `/api/...` — the guided tour and the
    // nav's meeting-date lookup build no tenant prefix. The shim routes them
    // here because the visitor is on a demo page; the table still has to
    // answer them.
    expect(call("GET", "tours")).not.toBeNull();
    expect(call("POST", "tours")).not.toBeNull();
    expect(call("GET", `meetings/${meetingId}`)).not.toBeNull();
  });

  it("does not claim a path it has never heard of", () => {
    expect(call("GET", "something/made/up")).toBeNull();
  });
});

describe("the demo applies the agenda's own rules, not just CRUD", () => {
  beforeEach(() => {
    resetDemoState();
  });

  it("refuses link and HTML attachments", () => {
    const meeting = findMeeting(meetingId);
    const section = meeting.sections.find((s) => s.items.length > 0)!;
    const item = section.items[0];
    const path = `meetings/${meetingId}/sections/${section.id}/items/${item.id}/attachments`;

    const link = call("POST", path, {
      agendaItemId: item.id,
      fileName: "Example",
      mimeType: "text/html",
      fileSize: 0,
      driveFileId: "",
      sortOrder: 1,
      url: "https://example.com",
    })!;
    expect(link.status).toBe(403);
    expect((link.body as { code: string }).code).toBe("demo-locked");

    const html = call("POST", path, {
      agendaItemId: item.id,
      fileName: "Snippet",
      mimeType: "text/html-snippet",
      fileSize: 10,
      driveFileId: "",
      sortOrder: 1,
      htmlContent: "<p>hi</p>",
    })!;
    expect(html.status).toBe(403);
  });

  it("inherits an item's privacy from its section", () => {
    const closed = findMeeting(meetingId).sections.find((s) => s.isPrivate)!;
    const res = call("POST", `meetings/${meetingId}/sections/${closed.id}/items`, {
      title: "Added to a closed session",
    })!;
    expect((res.body as { data: { isPrivate: boolean } }).data.isPrivate).toBe(true);
  });

  it("takes a section's items private with it", () => {
    const open = findMeeting(meetingId).sections.find(
      (s) => !s.isPrivate && s.items.length > 0,
    )!;
    call("PUT", `meetings/${meetingId}/sections/${open.id}`, { isPrivate: true });
    const after = findSection(meetingId, open.id);
    expect(after.items.every((i) => i.isPrivate)).toBe(true);
  });

  it("moves an item between sections on a sectionId change", () => {
    const meeting = findMeeting(meetingId);
    const from = meeting.sections.find((s) => s.items.length > 0)!;
    const to = meeting.sections.find((s) => s.id !== from.id)!;
    const item = from.items[0];

    call(
      "PUT",
      `meetings/${meetingId}/sections/${from.id}/items/${item.id}`,
      { sectionId: to.id },
    );

    expect(findSection(meetingId, from.id).items.map((i) => i.id)).not.toContain(item.id);
    expect(findSection(meetingId, to.id).items.map((i) => i.id)).toContain(item.id);
  });

  it("clones an agenda's structure without last month's attachments", () => {
    const source = findMeeting(meetingId);
    const res = call("POST", `meetings/${meetingId}/clone`, {
      title: "Cloned",
      type: "REGULAR",
      date: "2026-01-01",
      time: "7:00 PM",
      location: "Board Room",
      status: "DRAFT",
    })!;
    const clone = (res.body as { data: { id: string } }).data;
    const cloned = findMeeting(clone.id);
    expect(cloned.sections.length).toBe(source.sections.length);
    expect(cloned.sections.every((s) => s.id !== source.sections[0].id)).toBe(true);
    expect(cloned.sections.flatMap((s) => s.items).every((i) => i.attachments.length === 0)).toBe(true);
  });

  it("orders sections and items the way the real query does", () => {
    const meeting = findMeeting(meetingId);
    meeting.sections[0].sortOrder = 99;
    const sorted = sortedMeeting(meeting);
    expect(sorted.sections[sorted.sections.length - 1].sortOrder).toBe(99);
  });

  it("carries renumbered titles through a reorder, like the real endpoint", () => {
    // The ordinal prefix ("1.", "A.") is stored rather than derived, so a drag
    // renames everything below it. The builder sends those names with the
    // order in one request; if the demo drops them, a demo visitor's agenda
    // renumbers on screen and reverts on reload.
    const meeting = findMeeting(meetingId);
    const [first, second] = meeting.sections;
    const renamedItem = second.items[0];

    call("PUT", `meetings/${meetingId}/sections/reorder`, {
      order: [
        {
          id: second.id,
          sortOrder: 1,
          title: "1. Was Second",
          // Items are nested under the section they belong to — both this and
          // the real endpoint scope an item write to that section.
          ...(renamedItem ? { items: [{ id: renamedItem.id, title: "A. Renamed", sortOrder: 1 }] } : {}),
        },
        { id: first.id, sortOrder: 2, title: "2. Was First" },
      ],
    });

    expect(findSection(meetingId, second.id).title).toBe("1. Was Second");
    expect(findSection(meetingId, first.id).title).toBe("2. Was First");
    expect(findSection(meetingId, second.id).sortOrder).toBe(1);
    if (renamedItem) {
      expect(
        findSection(meetingId, second.id).items.find((i) => i.id === renamedItem.id)?.title
      ).toBe("A. Renamed");
    }
  });
});

describe("the demo seeds files a visitor can actually open", () => {
  beforeEach(() => {
    resetDemoState();
  });

  it("puts public and private files on the same public item", () => {
    const meeting = sortedMeeting(findMeeting(meetingId));
    const roof = meeting.sections
      .flatMap((s) => s.items)
      .find((i) => i.title.includes("Roof Replacement"))!;
    const pub = roof.attachments.filter((a) => !a.isPrivate);
    const priv = roof.attachments.filter((a) => a.isPrivate);
    expect(pub.length).toBeGreaterThan(0);
    expect(priv.length).toBeGreaterThan(0);
    expect(pub.every((a) => a.description && a.aiSummary)).toBe(true);
    expect(priv.every((a) => a.description && a.aiSummary)).toBe(true);
  });

  it("keeps closed-session files private", () => {
    const closed = findMeeting(meetingId).sections.find((s) => s.isPrivate)!;
    const files = closed.items.flatMap((i) => i.attachments);
    expect(files.length).toBeGreaterThan(0);
    expect(files.every((a) => a.isPrivate)).toBe(true);
  });

  it("serves an AI summary and a PDF for a seeded file", () => {
    const summary = call("GET", "attachments/demo-att-calendar/summary")!;
    expect(summary.status).toBe(200);
    expect((summary.body as { aiSummary: string }).aiSummary).toMatch(/Thanksgiving/);

    const file = call("GET", "attachments/demo-att-calendar/file")!;
    expect(file.status).toBe(200);
    expect(file.raw?.contentType).toBe("application/pdf");
    const header = new TextDecoder().decode(file.raw!.bytes.slice(0, 5));
    expect(header).toBe("%PDF-");
  });

  it("404s a file id the seed never had", () => {
    const res = call("GET", "attachments/demo-att-missing/file")!;
    expect(res.status).toBe(404);
  });
});

describe("guided tours play once per demo", () => {
  beforeEach(() => {
    resetDemoState();
  });

  const completed = (tourId: string) =>
    (handleDemoRequest("GET", "tours", null, new URLSearchParams({ tourId }))!.body as {
      completed: boolean;
    }).completed;

  it("remembers a dismissed tour across remounts of the page", () => {
    expect(completed("meeting-builder")).toBe(false);
    call("POST", "tours", { tourId: "meeting-builder" });
    expect(completed("meeting-builder")).toBe(true);
    // Each page's tour is its own.
    expect(completed("item-editor")).toBe(false);
  });

  it("plays them again after Start over", () => {
    call("POST", "tours", { tourId: "meeting-builder" });
    resetDemoState();
    expect(completed("meeting-builder")).toBe(false);
  });
});
