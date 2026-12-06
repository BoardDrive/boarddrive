import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The platform settings hook loads only the keys in PLATFORM_FORM_FIELDS. A
 * field a page renders but the list leaves out saves fine and then loads back
 * blank: the Review card's switch read "off" while the tool was on, and the
 * Pro tab's legal-review models did the same before it. This reads every page
 * that uses the hook and fails on a key the list is missing.
 */
const root = path.resolve(import.meta.dirname, "../../../../..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

const shared = read("src/app/(app)/platform/settings/_shared.tsx");
const listSrc = shared.slice(
  shared.indexOf("export const PLATFORM_FORM_FIELDS = ["),
  shared.indexOf("];", shared.indexOf("export const PLATFORM_FORM_FIELDS = ["))
);
const listed = new Set([...listSrc.matchAll(/"([A-Za-z0-9]+)"/g)].map((m) => m[1]));

const PAGES = [
  "src/app/(app)/platform/settings/page.tsx",
  "src/app/(app)/platform/settings/pro/page.tsx",
  "src/app/(app)/platform/rewards/page.tsx",
  "src/app/(app)/platform/billing/stripe/page.tsx",
];

describe("PLATFORM_FORM_FIELDS", () => {
  it.each(PAGES)("lists every setting %s reads or writes", (page) => {
    const src = read(page);
    const used = new Set(
      [...src.matchAll(/\b(?:val|setVal|isOn|toggle|envOf)\("([A-Za-z0-9]+)"/g)].map((m) => m[1])
    );
    const missing = [...used].filter((k) => !listed.has(k));
    expect(missing).toEqual([]);
  });

  it("finds the list it checks against", () => {
    expect(listed.has("reviewToolEnabled")).toBe(true);
    expect(listed.size).toBeGreaterThan(40);
  });
});
