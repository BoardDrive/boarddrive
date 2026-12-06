import { afterEach, describe, expect, it, vi } from "vitest";
import vm from "node:vm";
import { EARLY_EDITOR_FETCH_SCRIPT, takeEarlyEditorFetch } from "./early-editor-fetch";
import { parseEditorUrl } from "./editor-url";

/** Run the inline script as the browser would on `pathname`; return the URL it fetched. */
function runScript(pathname: string, respond: () => Promise<unknown> = async () => ({ ok: false, status: 500 })) {
  const fetched: string[] = [];
  const window: Record<string, unknown> = {};
  vm.runInNewContext(EARLY_EDITOR_FETCH_SCRIPT, {
    window,
    location: { pathname },
    fetch: (url: string) => {
      fetched.push(url);
      return respond();
    },
    Date,
  });
  return { fetched, window };
}

function expectedUrl(pathname: string): string | null {
  const target = parseEditorUrl(pathname);
  if (!target) return null;
  // The script sends the path segments as they are in the address bar.
  const [, , , rawMeeting, , rawItem] = pathname.split("/");
  return target.kind === "meeting"
    ? `${target.prefix}/api/meetings/${rawMeeting}/edit-data`
    : `${target.prefix}/api/meetings/${rawMeeting}/items/${rawItem}/edit-data`;
}

describe("early editor fetch script", () => {
  it("asks for exactly the URLs parseEditorUrl recognises, and nothing else", () => {
    for (const pathname of [
      "/board/meetings/m1/edit",
      "/board/meetings/m1/edit/",
      "/board/meetings/m1/items/i1",
      "/board/meetings/m1/items/i1/",
      "/demo/meetings/m1/edit",
      "/demo/meetings/m1/items/i1",
      "/board/dashboard",
      "/board/meetings/m1",
      "/board/meetings/m1/items",
      "/board/meetings/m1/minutes-review",
      "/board/meetings/m1/edit/extra",
      "/meetings/m1/edit",
      "/",
    ]) {
      const { fetched } = runScript(pathname);
      const want = expectedUrl(pathname);
      expect(fetched, pathname).toEqual(want ? [want] : []);
    }
  });
});

describe("takeEarlyEditorFetch", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stage(pathname: string, respond: () => Promise<unknown>) {
    const { window } = runScript(pathname, respond);
    vi.stubGlobal("window", window);
  }

  const ok = (data: unknown) => async () => ({ ok: true, status: 200, json: async () => ({ data }) });

  it("hands the answer to the first caller with the matching URL, once", async () => {
    stage("/board/meetings/m1/edit", ok({ meeting: { id: "m1" } }));
    const taken = takeEarlyEditorFetch<{ meeting: { id: string } }>("/board/api/meetings/m1/edit-data");
    expect(taken).not.toBeNull();
    expect(await taken!.result).toEqual({ ok: true, data: { meeting: { id: "m1" } } });
    expect(takeEarlyEditorFetch("/board/api/meetings/m1/edit-data")).toBeNull();
  });

  it("is not handed to a different request, and is spent by the asking", () => {
    stage("/board/meetings/m1/edit", ok({}));
    expect(takeEarlyEditorFetch("/board/api/meetings/OTHER/edit-data")).toBeNull();
    expect(takeEarlyEditorFetch("/board/api/meetings/m1/edit-data")).toBeNull();
  });

  it("reports a refusal as the loader's own fetch would", async () => {
    stage("/board/meetings/m1/edit", async () => ({ ok: false, status: 403 }));
    expect(await takeEarlyEditorFetch("/board/api/meetings/m1/edit-data")!.result).toEqual({
      ok: false,
      reason: "forbidden",
    });
    stage("/board/meetings/m1/edit", async () => ({ ok: false, status: 404 }));
    expect(await takeEarlyEditorFetch("/board/api/meetings/m1/edit-data")!.result).toEqual({
      ok: false,
      reason: "notfound",
    });
  });

  it("resolves null on a failure worth retrying, so the caller fetches itself", async () => {
    stage("/board/meetings/m1/edit", async () => {
      throw new Error("offline");
    });
    expect(await takeEarlyEditorFetch("/board/api/meetings/m1/edit-data")!.result).toBeNull();
    stage("/board/meetings/m1/edit", async () => ({ ok: false, status: 500 }));
    expect(await takeEarlyEditorFetch("/board/api/meetings/m1/edit-data")!.result).toBeNull();
  });
});
