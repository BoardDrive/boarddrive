import { describe, expect, it } from "vitest";
import { isSameOriginPath, safeCallbackPath } from "./safe-redirect";

describe("safeCallbackPath", () => {
  it("keeps ordinary in-app paths, queries and hashes", () => {
    for (const ok of ["/", "/dashboard", "/board/meetings/abc?x=1&y=2", "/a/b#frag", "/oauth/consent?client_id=c%20d"]) {
      expect(safeCallbackPath(ok)).toBe(ok);
    }
  });

  it("falls back for anything that can leave the site", () => {
    const bad = [
      "//evil.example",
      "/\\evil.example",
      "https://evil.example",
      "evil.example",
      "javascript:alert(1)",
      // Browsers strip these before resolving, which turns them into "//evil.example".
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r/evil.example",
      "/\u0000/evil.example",
      "/ /evil.example",
      "/ /evil.example",
      "",
    ];
    for (const value of bad) expect(safeCallbackPath(value, "/fallback")).toBe("/fallback");
  });

  it("falls back for missing input", () => {
    expect(safeCallbackPath(undefined, "/f")).toBe("/f");
    expect(safeCallbackPath(null, "/f")).toBe("/f");
  });
});

describe("isSameOriginPath", () => {
  it("is the same rule for the back-button path", () => {
    expect(isSameOriginPath("/meetings/1")).toBe(true);
    expect(isSameOriginPath("/%09/evil.example")).toBe(true); // still percent-encoded: the browser does not strip it
    expect(isSameOriginPath("/\t/evil.example")).toBe(false);
    expect(isSameOriginPath(null)).toBe(false);
  });
});
