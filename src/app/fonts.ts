import localFont from "next/font/local";

/** Body / UI */
export const manrope = localFont({
  src: "./fonts/manrope-variable.woff2",
  variable: "--font-manrope",
  weight: "200 800",
  display: "swap",
});

export const inter = localFont({
  src: "./fonts/inter-variable.woff2",
  variable: "--font-inter",
  weight: "100 900",
  display: "swap",
});

/**
 * AI minutes narrative body, serif. Latin subset only (variable weight and
 * optical size), upright and italic — the italic is the AI's motion quote.
 * Apply `newsreader.className` on the prose paragraphs only.
 */
export const newsreader = localFont({
  src: [
    { path: "./fonts/newsreader-normal-latin.woff2", weight: "200 800", style: "normal" },
    { path: "./fonts/newsreader-italic-latin.woff2", weight: "200 800", style: "italic" },
  ],
  variable: "--font-newsreader",
  display: "swap",
  // Only some pages use it, and only when chosen; the browser fetches an
  // @font-face on first use, so a preload is wasted bandwidth everywhere else.
  preload: false,
});

/**
 * The "Notes" agenda style (src/lib/viewer-font.ts). Latin subset, upright
 * only — the reading column never sets italic headings, and description HTML
 * italics fall back to a synthesized slant like the other bundled faces'.
 */
export const nunitoSans = localFont({
  src: "./fonts/nunito-sans-variable-latin.woff2",
  variable: "--font-nunito-sans",
  weight: "200 1000",
  display: "swap",
  preload: false,
});
