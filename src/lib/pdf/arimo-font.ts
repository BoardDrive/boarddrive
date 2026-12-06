// Arimo for @react-pdf/renderer: the face the finalized minutes PDF is set in.
//
// Arimo has Arial's exact metrics (it is the font Chrome OS shows for Arial),
// so the PDF lines up with the same minutes in Google Docs and Word, which
// use Arial (`MINUTES_FONT` in src/lib/minutes/text-sizes.ts). The files are
// the Latin and Latin Extended subsets of Fontsource's Arimo merged into one
// TTF per style; licence in public/fonts/arimo/OFL.txt. Resolved and traced
// like Inter (inter-font.ts, next.config.ts).
import path from "node:path";
import { Font } from "@react-pdf/renderer";

const FONT_DIR = path.join(process.cwd(), "public", "fonts", "arimo");
let registered = false;

export function ensureArimoRegistered() {
  if (registered) return;
  Font.register({
    family: "Arimo",
    fonts: [
      { src: path.join(FONT_DIR, "Arimo-Regular.ttf"), fontWeight: "normal" },
      { src: path.join(FONT_DIR, "Arimo-Italic.ttf"), fontWeight: "normal", fontStyle: "italic" },
      { src: path.join(FONT_DIR, "Arimo-Bold.ttf"), fontWeight: "bold" },
      { src: path.join(FONT_DIR, "Arimo-BoldItalic.ttf"), fontWeight: "bold", fontStyle: "italic" },
    ],
  });
  registered = true;
}
