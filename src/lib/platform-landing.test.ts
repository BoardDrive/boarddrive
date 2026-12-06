import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { districtDoorFor, platformSessionLanding } from "./platform-landing";

describe("platformSessionLanding", () => {
  it("sends a platform session to the district this browser last used", () => {
    expect(platformSessionLanding("board")).toBe(
      `/board/login?callbackUrl=${encodeURIComponent("/board/dashboard")}`
    );
  });

  it("falls back to /platform only when there is no district to default to", () => {
    expect(platformSessionLanding(null)).toBe("/platform/tenants");
    expect(platformSessionLanding(undefined)).toBe("/platform/tenants");
    expect(platformSessionLanding("")).toBe("/platform/tenants");
  });

  it("ignores a cookie value that is not a slug", () => {
    expect(platformSessionLanding("../evil")).toBe("/platform/tenants");
    expect(platformSessionLanding("https://evil.example")).toBe("/platform/tenants");
  });
});

describe("districtDoorFor", () => {
  it("is the district login page, coming back to the page asked for", () => {
    expect(districtDoorFor("board", "/board/meetings/1/edit?x=1")).toBe(
      `/board/login?callbackUrl=${encodeURIComponent("/board/meetings/1/edit?x=1")}`
    );
  });
});

/**
 * Every place that used to answer a platform session on a district path with
 * /platform/tenants. The owner's rule: the app is the default and /platform is
 * reached only by going there. A new `redirect("/platform/tenants")` in one of
 * these files is that bug coming back.
 */
describe("no district path sends a platform session to /platform", () => {
  const root = path.resolve(import.meta.dirname, "../..");
  const files = [
    "src/proxy.ts",
    "src/lib/tenant-page-guard.ts",
    "src/app/(app)/(home)/page.tsx",
    "src/app/(app)/dashboard/page.tsx",
    "src/app/(app)/policies/page.tsx",
  ];
  it.each(files)("%s", (file) => {
    const src = readFileSync(path.join(root, file), "utf8");
    expect(src).not.toMatch(/redirect\(\s*(new URL\(\s*)?["'`]\/platform\/tenants/);
  });
});
