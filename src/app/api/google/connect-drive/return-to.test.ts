import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { safeCallbackPath } from "@/lib/safe-redirect";

// The route sends the browser to `returnTo` after a Google round trip. It must
// use the shared same-origin check: a leading-slash test let "/\evil.example"
// and "/%09/evil.example" through, both of which a browser follows off-site.
const source = readFileSync(path.join(__dirname, "route.ts"), "utf8");

describe("/api/google/connect-drive returnTo", () => {
  it("is sanitised by safeCallbackPath, not a hand-rolled prefix check", () => {
    expect(source).toMatch(/safeCallbackPath\(\s*req\.nextUrl\.searchParams\.get\("returnTo"\)/);
    expect(source).not.toMatch(/startsWith\("\/\/"\)/);
  });

  it("falls back to / for the inputs the old check let through", () => {
    for (const value of ["/\\evil.example", "/\t/evil.example", "/\n/evil.example"]) {
      expect(safeCallbackPath(value, "/")).toBe("/");
    }
    expect(safeCallbackPath("/board/meetings/abc?open=agenda", "/")).toBe(
      "/board/meetings/abc?open=agenda"
    );
  });
});
