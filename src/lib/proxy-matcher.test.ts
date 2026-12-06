/**
 * Which requests the proxy fronts, compiled the way Next compiles the matcher.
 *
 * District pages skip the proxy so the CDN can serve their shell on a cold
 * start (src/app/[tenant], scripts/gen-tenant-routes.mjs); everything that
 * needs the proxy — APIs, login doors, unslugged routes, reserved paths — must
 * still go through it. A reserved first segment must never be read as a slug:
 * /demo/meetings/1/edit skipping the proxy would lose the demo's header strip.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as pageStaticInfo from "next/dist/build/analysis/get-page-static-info";
import { RESERVED_PATHS } from "./auth-tenant";

const source = readFileSync(path.join(process.cwd(), "src/proxy.ts"), "utf8");
const raw = /matcher: \[[\s\S]*?\n {4}"(.*)",\n {2}\]/.exec(source)?.[1];
const matcher: string = JSON.parse(`"${raw}"`);
// Next's own matcher compiler (the export is not in its type declarations).
const { getMiddlewareMatchers } = pageStaticInfo as unknown as {
  getMiddlewareMatchers: (m: string[], cfg: unknown) => { regexp: string }[];
};
const [compiled] = getMiddlewareMatchers([matcher], { i18n: null });
const fronted = (p: string) => new RegExp(compiled.regexp).test(p);

describe("proxy matcher", () => {
  it.each([
    "/lhs/dashboard",
    "/lhs/dashboard/",
    "/lhs/archive",
    "/lhs/policies",
    "/lhs/help",
    "/lhs/help/loaders",
    "/lhs/meetings/abc",
    "/lhs/meetings/abc/edit",
    "/lhs/meetings/abc/items/def",
    "/lhs/admin/settings/meeting",
    "/lhs/oauth/consent",
  ])("leaves the district page %s to src/app/[tenant]", (p) => {
    expect(fronted(p)).toBe(false);
  });

  it.each([
    "/",
    "/lhs",
    "/lhs/login",
    "/lhs/login/check-email",
    "/lhs/auth/link",
    "/lhs/auth/redirect",
    "/lhs/api/meetings/sidebar",
    "/lhs/api/dashboard",
    "/lhs/meetings",
    "/dashboard",
    "/admin/settings",
    "/meetings/abc/edit",
    "/help/loaders",
    "/platform/tenants",
    "/demo/meetings/1/edit",
    "/api/auth/callback/google",
    "/sw.js",
  ])("fronts %s", (p) => {
    expect(fronted(p)).toBe(true);
  });

  it("never reads a reserved first segment as a district", () => {
    const listed = /\(\?!\(\?:([^)]*)\)\(\?:\/\|\$\)\)/.exec(matcher)?.[1];
    expect(listed, "reserved list not found in the matcher").toBeTruthy();
    const inMatcher = new Set(listed!.split("|").map((s) => s.replace(/\\\./g, ".")));
    expect([...inMatcher].sort()).toEqual([...RESERVED_PATHS].sort());
    for (const reserved of RESERVED_PATHS) {
      // Skipped outright by the matcher's own exclusions (static file names,
      // the Sentry tunnel), so never fronted whatever follows them.
      if (reserved.includes(".") || reserved === "monitoring") continue;
      expect(fronted(`/${reserved}/dashboard`), reserved).toBe(true);
      expect(fronted(`/${reserved}/meetings/x/edit`), reserved).toBe(true);
    }
  });
});
