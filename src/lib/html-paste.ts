import sanitizeHtml from "sanitize-html";
import { HTML_PASTE_CDN_HOSTS, HTML_PASTE_MAX_BYTES } from "./html-paste-limits";

// The two constants below are defined in a sanitizer-free module so client
// components can read them without pulling sanitize-html into the browser
// bundle. Re-exported here so server callers keep one import.
export { HTML_PASTE_CDN_HOSTS, HTML_PASTE_MAX_BYTES } from "./html-paste-limits";

const ALLOWED_HOST_SET = new Set<string>(HTML_PASTE_CDN_HOSTS);

function isAllowedSrcUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const u = new URL(value);
    if (u.protocol !== "https:") return false;
    return ALLOWED_HOST_SET.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

const SANITIZE_OPTS: sanitizeHtml.IOptions = {
  // Permissive — AI-generated charts and infographics use a wide HTML/SVG
  // surface. Safety comes from the sandboxed iframe + CSP, not from the
  // tag allowlist.
  allowedTags: false,
  allowedAttributes: false,
  // Allow <script>, <style>, <iframe>, etc. in the sanitizer; the iframe
  // sandbox + CSP keep them isolated.
  allowVulnerableTags: true,
  allowedSchemes: ["http", "https", "data", "mailto"],
  allowedSchemesByTag: {
    img: ["http", "https", "data"],
  },
  allowedSchemesAppliedToAttributes: ["href", "src", "cite"],
  transformTags: {
    // Strip <script src> from non-allowlisted hosts. Inline <script> bodies
    // are kept (executable in the null-origin sandbox where they can't
    // touch the parent app).
    script: (tagName, attribs) => {
      if (attribs.src && !isAllowedSrcUrl(attribs.src)) {
        return { tagName: "script", attribs: {}, text: "" };
      }
      return { tagName, attribs };
    },
    // Same for stylesheets.
    link: (tagName, attribs) => {
      const rel = (attribs.rel || "").toLowerCase();
      if (rel.includes("stylesheet") && !isAllowedSrcUrl(attribs.href)) {
        return { tagName: "link", attribs: {} };
      }
      return { tagName, attribs };
    },
  },
};

export interface SanitizedPaste {
  html: string;
  byteLength: number;
}

export class HtmlPasteValidationError extends Error {}

// Sanitize an HTML paste before storing it. Throws HtmlPasteValidationError
// for empty input or input over HTML_PASTE_MAX_BYTES.
export function sanitizeHtmlPaste(input: string): SanitizedPaste {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw new HtmlPasteValidationError("HTML content is empty");
  }
  const inputBytes = Buffer.byteLength(input, "utf8");
  if (inputBytes > HTML_PASTE_MAX_BYTES) {
    throw new HtmlPasteValidationError(
      `HTML content exceeds ${HTML_PASTE_MAX_BYTES} bytes`
    );
  }
  const cleaned = sanitizeHtml(input, SANITIZE_OPTS);
  return { html: cleaned, byteLength: Buffer.byteLength(cleaned, "utf8") };
}

// Build the Content-Security-Policy header for the iframe render route. The
// `sandbox allow-scripts` directive forces the browser to assign the rendered
// document an opaque (null) origin — even on a direct top-level navigation, not
// just when embedded in our sandboxed iframe. Crucially it omits
// `allow-same-origin`, so 'unsafe-inline' scripts can't touch the parent app,
// read document.cookie/localStorage, or reach window.parent. We still narrow
// connect-src to 'none' to block exfiltration via fetch/XHR/WebSocket.
export function htmlPasteContentSecurityPolicy(): string {
  const cdnHosts = HTML_PASTE_CDN_HOSTS.map((h) => `https://${h}`).join(" ");
  return [
    "default-src 'none'",
    // MUST NOT include allow-same-origin — that would re-grant the app origin.
    "sandbox allow-scripts",
    `script-src 'unsafe-inline' ${cdnHosts}`,
    `style-src 'unsafe-inline' ${cdnHosts}`,
    `font-src data: ${cdnHosts}`,
    "img-src data: https:",
    "media-src data: https:",
    "connect-src 'none'",
    "frame-src 'none'",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}
