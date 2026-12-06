import { describe, expect, it, beforeEach, vi } from "vitest";

import { markItemAsNew, takeItemIsNew } from "./new-item-handoff";

/**
 * The one-shot rule is the whole point of this module: the editor selects the
 * placeholder title exactly once, for the item the + just created. A second
 * `true` would re-select the title of an item someone is part way through
 * naming, wiping what they had typed on the next render.
 */

function installStorage(): Map<string, string> {
  const store = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  return store;
}

describe("new-item-handoff", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports a marked item as new exactly once", () => {
    installStorage();
    markItemAsNew("item-1");
    expect(takeItemIsNew("item-1")).toBe(true);
    expect(takeItemIsNew("item-1")).toBe(false);
  });

  it("only answers for the item that was marked", () => {
    installStorage();
    markItemAsNew("item-1");
    expect(takeItemIsNew("item-2")).toBe(false);
    // Asking about another item must not consume the note.
    expect(takeItemIsNew("item-1")).toBe(true);
  });

  it("is false when nothing was marked", () => {
    installStorage();
    expect(takeItemIsNew("item-1")).toBe(false);
  });

  it("keeps only the most recent mark", () => {
    installStorage();
    markItemAsNew("item-1");
    markItemAsNew("item-2");
    expect(takeItemIsNew("item-1")).toBe(false);
    expect(takeItemIsNew("item-2")).toBe(true);
  });

  it("stays quiet when storage throws (private mode, storage disabled)", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    });
    expect(() => markItemAsNew("item-1")).not.toThrow();
    expect(takeItemIsNew("item-1")).toBe(false);
  });
});
