/**
 * Keeps the dashboard's cold start from loading code it does not use.
 *
 * Everything a page statically imports is loaded and run before a cold server
 * instance can send its first byte. On 2026-11-03 the dashboard reached the
 * `@/ee` barrel through one import (upgradePath in billing/guard.ts), and the
 * barrel loads every EE module: text-to-speech, the spreadsheet and Word
 * readers, the DOCX writer, the AI SDK, the name detector's NLP library, Sentry
 * wrappers. A cold request loaded 145 packages instead of 8, and measured on a
 * production build took ~1.5 s to its first byte instead of ~0.3 s.
 *
 * This walks the static import graph from the files that render the dashboard
 * and fails, printing the chain, if any of them can reach the barrel or the NLP
 * library again. The fix is to import the specific thing the page needs from
 * a module that does not pull the barrel in, or to load it on demand
 * (`await import(...)`) where it is used.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const ENTRY_POINTS = ["src/app/(app)/dashboard/page.tsx", "src/app/app-shell.tsx", "src/app/(app)/layout.tsx"];
const EXTS = [".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx"];

function resolveLocal(spec: string, from: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(ROOT, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const ext of EXTS) if (existsSync(base + ext)) return base + ext;
  return null;
}

/** Static, value-level imports and re-exports of a file: local files, plus packages as "pkg:<name>". */
function staticImports(file: string): string[] {
  const src = readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const out: string[] = [];
  const re =
    /(?:^|\n)\s*(?:import|export)\s+(type\s+)?([^'";]*?)\s*from\s*["']([^"']+)["']|(?:^|\n)\s*import\s*["']([^"']+)["']/g;
  for (const m of src.matchAll(re)) {
    if (m[1]) continue; // `import type` / `export type`
    if (m[2] && /^\{\s*(type\s+\w+\s*,?\s*)+\}$/.test(m[2].trim())) continue; // `{ type A, type B }`
    const spec = (m[3] ?? m[4])!;
    const local = resolveLocal(spec, file);
    if (local) out.push(local);
    else if (!spec.startsWith(".") && !spec.startsWith("@/")) out.push("pkg:" + spec);
  }
  return out;
}

/** Shortest static import chain from `entries` (default: the dashboard's) to `target`, or null. */
function chainTo(target: string, entries: string[] = ENTRY_POINTS): string[] | null {
  const starts = entries.map((f) => path.join(ROOT, f));
  const prev = new Map<string, string | null>(starts.map((s) => [s, null]));
  const queue = [...starts];
  while (queue.length) {
    const file = queue.shift()!;
    if (file === target) break;
    if (file.startsWith("pkg:")) continue;
    for (const dep of staticImports(file)) {
      if (!prev.has(dep)) {
        prev.set(dep, file);
        queue.push(dep);
      }
    }
  }
  if (!prev.has(target)) return null;
  const chain: string[] = [];
  for (let c: string | null | undefined = target; c; c = prev.get(c)) chain.unshift(c.replace(ROOT + "/", ""));
  return chain;
}

describe("dashboard cold start", () => {
  it("does not import the @/ee barrel", () => {
    const chain = chainTo(path.join(ROOT, "src/ee/index.ts"));
    expect(chain, chain ? `import chain:\n  ${chain.join("\n  -> ")}` : "").toBeNull();
  });

  it.each(["compromise", "@google-cloud/text-to-speech", "exceljs", "mammoth", "docx", "@huggingface/transformers"])(
    "does not statically import %s",
    (pkg) => {
      const chain = chainTo("pkg:" + pkg);
      expect(chain, chain ? `import chain:\n  ${chain.join("\n  -> ")}` : "").toBeNull();
    }
  );

  it("would catch the regression it guards against", () => {
    // The import that caused it: billing/guard.ts reaches the barrel.
    expect(staticImports(path.join(ROOT, "src/lib/billing/guard.ts"))).toContain(
      path.join(ROOT, "src/ee/index.ts")
    );
  });
});

/**
 * /api/config/public answers "is hosted storage configured?" and "is Drive
 * configured?" for pages as they load. Static imports used to make it load the
 * AWS S3 client and the Google Drive client to answer them (~40 packages on
 * every cold instance); the clients now load where they are actually built.
 */
describe("/api/config/public cold start", () => {
  const ROUTE = ["src/app/api/config/public/route.ts"];
  it.each(["@aws-sdk/client-s3", "@googleapis/drive", "google-auth-library"])(
    "does not statically import %s",
    (pkg) => {
      const chain = chainTo("pkg:" + pkg, ROUTE);
      expect(chain, chain ? `import chain:\n  ${chain.join("\n  -> ")}` : "").toBeNull();
    }
  );
});
