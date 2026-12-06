import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createReturnTracker,
  RETURN_WARMUP_IDLE_MS,
  selectWarmHrefs,
  WARM_HEAD_PATHS,
} from "./return-warmup";

const IDLE = RETURN_WARMUP_IDLE_MS;

describe("createReturnTracker", () => {
  it("does not warm while the user is continuously present", () => {
    const t = createReturnTracker(0);
    for (let now = 1_000; now < 5 * IDLE; now += 1_000) {
      expect(t.seen(now)).toBe(false);
    }
  });

  it("warms on the first sign of presence after an idle gap", () => {
    const t = createReturnTracker(0);
    expect(t.seen(IDLE)).toBe(true);
  });

  it("warms once per return, not on every event that follows it", () => {
    const t = createReturnTracker(0);
    expect(t.seen(IDLE + 10)).toBe(true);
    expect(t.seen(IDLE + 20)).toBe(false);
    expect(t.seen(IDLE + 30)).toBe(false);
  });

  it("warms again after the next idle gap", () => {
    const t = createReturnTracker(0);
    expect(t.seen(IDLE)).toBe(true);
    expect(t.seen(2 * IDLE + 5)).toBe(true);
  });

  it("never warms twice within the idle window, even across two short gaps", () => {
    // The spacing guard: two returns can't cost more than one request a minute.
    const t = createReturnTracker(0, 1_000);
    expect(t.seen(1_000)).toBe(true);
    expect(t.seen(1_500)).toBe(false);
  });
});

describe("selectWarmHrefs", () => {
  it("keeps in-app pages in DOM order and drops the current page", () => {
    expect(
      selectWarmHrefs(["/board/dashboard", "/board/meetings/m1", "/board/policies"], "/board/dashboard"),
    ).toEqual(["/board/meetings/m1", "/board/policies"]);
  });

  it("drops other origins, protocol-relative hrefs and non-path hrefs", () => {
    expect(
      selectWarmHrefs(["https://example.com/x", "//evil.test/x", "mailto:a@b.c", "#main-content", "/help"], "/"),
    ).toEqual(["/help"]);
  });

  it("never prefetches API routes or the pages that act on render", () => {
    expect(
      selectWarmHrefs(
        [
          "/board/api/meetings/m1/agenda-pdf",
          "/api/auth/signout",
          "/auth/link",
          "/board/login",
          "/signup",
          "/board/meetings/m1",
        ],
        "/",
      ),
    ).toEqual(["/board/meetings/m1"]);
  });

  it("does not mistake a segment containing a blocked word for the word", () => {
    expect(selectWarmHrefs(["/board/meetings/apiary", "/authors"], "/")).toEqual([
      "/board/meetings/apiary",
      "/authors",
    ]);
  });

  it("dedupes, ignoring hash and trailing slash, but keeps distinct queries", () => {
    expect(
      selectWarmHrefs(
        ["/help", "/help/", "/help#faq", "/archive?year=2025", "/archive?year=2025#x", "/archive?year=2024"],
        "/dashboard",
      ),
    ).toEqual(["/help", "/archive?year=2025", "/archive?year=2024"]);
  });

  it("caps the count", () => {
    const hrefs = Array.from({ length: 30 }, (_, i) => `/meetings/m${i}`);
    expect(selectWarmHrefs(hrefs, "/", 5)).toHaveLength(5);
  });
});

describe("WARM_HEAD_PATHS", () => {
  // A path with no HEAD export would run the route's full GET on every warm-up
  // (Next answers HEAD with GET), and one with no route at all would 404.
  it.each(WARM_HEAD_PATHS.map((p) => [p]))("%s is a route that answers HEAD with warmHead", (path) => {
    const segments = path
      .split("/")
      .filter(Boolean)
      .map((seg) => (seg === "warm" ? null : seg));
    // Resolve each `warm` placeholder to the dynamic folder at that position.
    let dir = join(process.cwd(), "src", "app");
    for (const seg of segments) {
      if (seg !== null) {
        dir = join(dir, seg);
        continue;
      }
      const dynamic = ["[id]", "[itemId]"].map((d) => join(dir, d)).find((d) => existsSync(d));
      expect(dynamic, `no dynamic segment under ${dir}`).toBeDefined();
      dir = dynamic!;
    }
    const file = join(dir, "route.ts");
    expect(existsSync(file), `${file} missing`).toBe(true);
    expect(readFileSync(file, "utf8")).toMatch(/^export const HEAD = warmHead;$/m);
  });
});
