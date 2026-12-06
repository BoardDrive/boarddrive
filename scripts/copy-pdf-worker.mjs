/**
 * Copy pdfjs-dist's worker into public/ so the inline PDF viewer can load it
 * same-origin. The file is gitignored (it tracks the installed package version).
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// The legacy build, to match the library pdf-viewer.tsx imports (see there).
const src = join(root, "node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs");
const dest = join(root, "public/pdf.worker.min.mjs");

if (!existsSync(src)) {
  console.warn("[copy-pdf-worker] skip — pdfjs-dist worker not installed");
  process.exit(0);
}

mkdirSync(join(root, "public"), { recursive: true });
copyFileSync(src, dest);
