/**
 * The HTML-paste constants that are safe to import from the browser.
 *
 * They live apart from `html-paste.ts` because that module imports
 * `sanitize-html` at the top level. `html-paste-input.tsx` is a client
 * component and needs nothing but the byte cap, so importing it from there
 * pulled sanitize-html and htmlparser2 — about 95 kB gzipped of server-grade
 * sanitizer — into the browser bundle to read one number.
 *
 * Nothing here may import the sanitizer, directly or transitively.
 */

// Hosts that AI chatbots commonly use when emitting HTML/JS in their canvas /
// artifact outputs. Scripts and stylesheets sourced from any other host are
// stripped during sanitization. The render route's CSP enforces the same
// allowlist as defense-in-depth.
export const HTML_PASTE_CDN_HOSTS = [
  "cdn.tailwindcss.com",
  "cdn.jsdelivr.net",
  "cdnjs.cloudflare.com",
  "unpkg.com",
  "esm.sh",
  "d3js.org",
  "cdn.plot.ly",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
] as const;

// Hard cap to keep DB rows reasonable and to prevent oversized pastes from
// blowing up the editor. AI-generated chart snippets are typically <50KB.
export const HTML_PASTE_MAX_BYTES = 500_000;
