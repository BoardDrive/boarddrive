import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// next.config.ts's default export is wrapped by withWorkflow(), which leaves no
// introspectable `headers()` on the exported object, so the policy is read from
// the source text rather than by calling it.
function directive(name: string): string {
  const source = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
  // Either quote style: directives that interpolate a shared host list
  // (DocAccess) are template literals.
  const match = source.match(new RegExp(`["\`]${name}([^"\`]*)["\`]`));
  if (!match) throw new Error(`no ${name} directive in next.config.ts`);
  return match[1];
}

// The document viewer frames a same-origin blob: URL to preview PDFs on every
// non-iOS browser. Firefox enforces blob: against frame-src strictly, where
// Chrome and Safari allow it under 'self' — so dropping it paints a blank pane
// on that one browser, after the download has already succeeded, and nothing
// else in this repo would catch it.
describe("base CSP", () => {
  it("allows the blob: URLs the app builds at runtime", () => {
    for (const name of ["frame-src", "img-src", "media-src", "worker-src"]) {
      expect(directive(name), name).toContain("blob:");
    }
  });
});
