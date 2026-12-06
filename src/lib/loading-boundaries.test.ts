import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A loading.tsx that renders nothing is a Suspense boundary whose fallback is
 * a blank page: Next swaps it in on every client navigation into the segment,
 * so the content area goes empty until the server render lands. Without the
 * file, Next keeps the previous page on screen instead. See the note at the
 * top of src/lib/route-skeleton.ts.
 */
function findLoadingFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) findLoadingFiles(full, out);
    else if (name === "loading.tsx") out.push(full);
  }
  return out;
}

describe("route loading boundaries", () => {
  it("no loading.tsx renders nothing", () => {
    const blank = findLoadingFiles(join(process.cwd(), "src/app")).filter((file) =>
      /return\s+null\s*;?\s*\}/.test(readFileSync(file, "utf8"))
    );
    expect(blank).toEqual([]);
  });
});
