// Shared Inter font registration for @react-pdf/renderer.
//
// Resolves OTF/TTF files from public/fonts/inter/ via process.cwd(), which
// resolves to the function root on Vercel (the public dir is bundled by
// Next.js's standalone output and explicitly traced via
// outputFileTracingIncludes in next.config.ts). react-pdf caches Font.register
// globally; this guard ensures we only do the work once per Lambda warm
// period.
import path from "node:path";
import { Font } from "@react-pdf/renderer";

const FONT_DIR = path.join(process.cwd(), "public", "fonts", "inter");
let registered = false;

export function ensureInterRegistered() {
  if (registered) return;
  Font.register({
    family: "Inter",
    fonts: [
      { src: path.join(FONT_DIR, "Inter-Regular.ttf"),    fontWeight: "normal" },
      { src: path.join(FONT_DIR, "Inter-Italic.ttf"),     fontWeight: "normal", fontStyle: "italic" },
      { src: path.join(FONT_DIR, "Inter-Bold.ttf"),       fontWeight: "bold" },
      { src: path.join(FONT_DIR, "Inter-BoldItalic.ttf"), fontWeight: "bold",   fontStyle: "italic" },
    ],
  });
  // Inter's default hyphenation is aggressive; for formal documents we'd
  // rather wrap on whitespace than hyphenate mid-word.
  Font.registerHyphenationCallback((word) => [word]);
  registered = true;
}
