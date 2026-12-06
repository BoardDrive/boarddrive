import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";

/**
 * Only the public agenda PDF route may open a meeting to anonymous visitors
 * under the PDF-only archive mode.
 *
 * `meetingAccessDenied(row, user, surface)` defaults `surface` to "full", the
 * Public Portal's answer, so a route that names nothing is safe. What this
 * guards is the other direction: a route that passes "pdf" (or "listing")
 * serves a Core district's anonymous visitors something they did not pay the
 * Portal for. Adding one is a pricing decision, and should fail here first.
 *
 * Source-level on purpose, like drive-connect-gate.test.ts: the property is
 * that the weaker surface appears in exactly one place.
 */
const ALLOWED = new Set(["src/app/api/meetings/[id]/agenda-pdf/route.ts"]);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

describe("the PDF-only surface", () => {
  const root = process.cwd();
  const weaker = /meetingAccessDenied\([^)]*,\s*["'](pdf|listing)["']\s*\)/;

  it("is opened by the agenda PDF route and nothing else", () => {
    const offenders = sourceFiles(join(root, "src"))
      .map((p) => p.slice(root.length + 1))
      .filter((p) => !ALLOWED.has(p))
      .filter((p) => weaker.test(readFileSync(join(root, p), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("is still opened by the agenda PDF route", () => {
    // Without this the test above passes on a route that lost its surface,
    // which would quietly close Core districts' PDFs.
    for (const p of ALLOWED) {
      expect(readFileSync(join(root, p), "utf8")).toMatch(weaker);
    }
  });
});
