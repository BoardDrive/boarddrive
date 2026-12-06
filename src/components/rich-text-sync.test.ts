import { describe, expect, it, vi } from "vitest";
import { syncExternalContent } from "./rich-text-sync";

/** A stand-in for a TipTap editor. A destroyed one has had its schema nulled,
 *  so serializing it throws exactly as TipTap 3 does. */
function fakeEditor(html: string, destroyed = false) {
  const setContent = vi.fn();
  return {
    isDestroyed: destroyed,
    getHTML: () => {
      if (destroyed) throw new TypeError("Cannot read properties of null (reading 'cached')");
      return html;
    },
    commands: { setContent },
    setContent,
  };
}

describe("syncExternalContent", () => {
  it("puts a replaced content prop into a live editor", () => {
    const e = fakeEditor("<p>old</p>");
    syncExternalContent(e as never, "<p>new</p>", { current: false });
    expect(e.setContent).toHaveBeenCalledWith("<p>new</p>", { emitUpdate: false });
  });

  it("skips once for the editor's own edit", () => {
    const e = fakeEditor("<p>old</p>");
    const own = { current: true };
    syncExternalContent(e as never, "<p>new</p>", own);
    expect(e.setContent).not.toHaveBeenCalled();
    expect(own.current).toBe(false);
  });

  it("leaves an editor alone when the prop already matches", () => {
    const e = fakeEditor("<p>same</p>");
    syncExternalContent(e as never, "<p>same</p>", { current: false });
    expect(e.setContent).not.toHaveBeenCalled();
  });

  // BOARDDRIVE-APP-4. A page hidden in a React <Activity> boundary (Next keeps
  // visited routes that way) runs its effect cleanups, and useEditor destroys
  // the editor a tick later. When the page is shown again, effects reconnect
  // with the hidden render's state — the destroyed instance — before the
  // replacement editor has re-rendered in. The replacement is created from the
  // current `content` and reruns this effect, so there is nothing to sync.
  it("does nothing with a destroyed editor", () => {
    const e = fakeEditor("", true);
    const own = { current: false };
    expect(() => syncExternalContent(e as never, "<p>new</p>", own)).not.toThrow();
    expect(e.setContent).not.toHaveBeenCalled();
  });
});
