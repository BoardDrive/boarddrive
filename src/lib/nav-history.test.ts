import { describe, it, expect, beforeEach, vi } from "vitest";
import { recordPath, previousPath, isSafeInternalPath } from "./nav-history";

function fakeSessionStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

beforeEach(() => {
  vi.stubGlobal("sessionStorage", fakeSessionStorage());
});

describe("previousPath", () => {
  it("returns where you came from when the tracker has not recorded the arrival yet", () => {
    recordPath("/dashboard");
    // Child effects run before the layout's tracker, so /meetings/x is not
    // recorded at the moment the viewer asks.
    expect(previousPath("/meetings/x")).toBe("/dashboard");
  });

  it("returns the same answer once the tracker HAS recorded the arrival", () => {
    recordPath("/dashboard");
    recordPath("/meetings/x");
    expect(previousPath("/meetings/x")).toBe("/dashboard");
  });

  it("survives a reload of the destination", () => {
    recordPath("/archive");
    recordPath("/meetings/x");
    // A reload re-asks with the same stored pair.
    expect(previousPath("/meetings/x")).toBe("/archive");
    expect(previousPath("/meetings/x")).toBe("/archive");
  });

  it("does not shift on a search-param-only re-record of the same path", () => {
    recordPath("/meetings/x/edit");
    recordPath("/meetings/x");
    recordPath("/meetings/x");
    expect(previousPath("/meetings/x")).toBe("/meetings/x/edit");
  });

  it("is null on a cold open with no history", () => {
    expect(previousPath("/meetings/x")).toBeNull();
  });

  it("tracks each of the real entry points", () => {
    for (const from of ["/dashboard", "/archive", "/meetings/x/edit", "/meetings/x/items/i1"]) {
      sessionStorage.clear();
      recordPath(from);
      expect(previousPath("/meetings/x")).toBe(from);
    }
  });

  it("does not throw when storage is unavailable", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
    });
    expect(() => recordPath("/dashboard")).not.toThrow();
    expect(previousPath("/meetings/x")).toBeNull();
  });
});

describe("isSafeInternalPath", () => {
  it("accepts in-app paths", () => {
    expect(isSafeInternalPath("/dashboard")).toBe(true);
    expect(isSafeInternalPath("/district/meetings/x/edit")).toBe(true);
  });

  it("rejects anything that would leave the site", () => {
    // sessionStorage is writable by anything on the page, so a planted value
    // must not become an open redirect on the Back button.
    expect(isSafeInternalPath("//evil.example")).toBe(false);
    expect(isSafeInternalPath("https://evil.example")).toBe(false);
    expect(isSafeInternalPath("javascript:alert(1)")).toBe(false);
    expect(isSafeInternalPath("")).toBe(false);
    expect(isSafeInternalPath(null)).toBe(false);
  });
});
