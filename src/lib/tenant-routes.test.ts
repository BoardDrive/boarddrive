/**
 * Every district page in src/app/(app) has its mirror in src/app/[tenant].
 *
 * The proxy no longer fronts /{slug}/dashboard, /{slug}/meetings/..., etc.
 * (src/proxy.ts), so those URLs reach the app only through the [tenant] tree.
 * A district page added without regenerating would 404 on its real URL; a
 * mirror left stale would render the wrong page or skip a check.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { GUARD_BESIDE, checkTenantRoutes, planTenantRoutes } from "../../scripts/gen-tenant-routes.mjs";

describe("src/app/[tenant] mirrors", () => {
  it("matches the generator (run: node scripts/gen-tenant-routes.mjs)", () => {
    expect(checkTenantRoutes(process.cwd())).toEqual([]);
  });

  it("guards every page mirror before rendering it", () => {
    const plan: Map<string, string> = planTenantRoutes(process.cwd());
    const pages = [...plan].filter(([rel]) => rel.endsWith("page.tsx"));
    expect(pages.length).toBeGreaterThan(20);
    for (const [rel, text] of pages) {
      const guard = text.indexOf("await guardTenantPage(");
      expect(guard, rel).toBeGreaterThan(-1);
      if (GUARD_BESIDE.includes(rel)) continue;
      expect(guard, rel).toBeLessThan(text.indexOf("return <Inner"));
    }
  });

  it("lets the guard run beside the page only for client shells that take no data", () => {
    // These mirrors render before their guard has answered, so the page itself
    // must hold nothing worth guarding: a client file, no props, and its data
    // behind a route that checks access itself.
    const plan: Map<string, string> = planTenantRoutes(process.cwd());
    expect([...GUARD_BESIDE].sort()).toEqual([
      "meetings/[id]/edit/page.tsx",
      "meetings/[id]/items/[itemId]/page.tsx",
    ]);
    for (const rel of GUARD_BESIDE) {
      const src = readFileSync(path.join(process.cwd(), "src/app/(app)", rel), "utf8");
      expect(src.startsWith('"use client"'), rel).toBe(true);
      expect(src, rel).toMatch(/export default function \w+\(\)/);
      const mirror = plan.get(rel)!;
      expect(mirror, rel).toContain("<Guard {...props} />");
      expect(mirror, rel).toContain("<Page />");
      expect(mirror, rel).toContain("await guardTenantPage(");
    }
  });
});
