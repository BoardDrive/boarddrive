import sanitizeHtmlLib from "sanitize-html";

// Canonical allowlist for rendering rich-text description/motion HTML. Shared
// by every component that injects description HTML into the DOM so the policy
// can't drift between render sites. `a` is the only href-bearing tag allowed,
// and `allowedSchemes`/`allowedSchemesAppliedToAttributes` restrict its href
// to http/https/mailto — javascript:/data: URLs are dropped (the attribute is
// removed, not just the tag). No `img`/`script` tags are permitted, so there
// is no src sink.
export const DESCRIPTION_SANITIZE_OPTS: sanitizeHtmlLib.IOptions = {
  allowedTags: [
    "b", "strong", "i", "em", "u", "ul", "ol", "li", "p", "br",
    "h1", "h2", "h3",
    "a",
    "table", "thead", "tbody", "tr", "th", "td",
  ],
  allowedAttributes: {
    a: ["href", "target", "rel"],
    td: ["colspan", "rowspan", "data-label"],
    th: ["colspan", "rowspan", "scope"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesAppliedToAttributes: ["href"],
  disallowedTagsMode: "discard",
};

/**
 * Storage allowlist for rich text, applied when a description or motion is
 * WRITTEN. Deliberately wider than DESCRIPTION_SANITIZE_OPTS above.
 *
 * The two lists answer different questions. The viewer list is "what does the
 * public agenda render", and running stored content through it on the way in
 * would silently delete headings, blockquotes, code blocks and alignment —
 * things the TipTap editor can legitimately produce and the editor itself
 * displays. This list is "what can the editor produce", so it accepts all of
 * that and rejects only what no editor output ever contains: script, style,
 * iframe, object, embed, event-handler attributes, and javascript:/data: URLs.
 *
 * Why it exists at all: the agenda editor renders description HTML through
 * <DescriptionView>, which injects it with dangerouslySetInnerHTML and does
 * not sanitize. The viewer read path sanitizes (see sanitizeSectionForViewer
 * in src/lib/db/queries.ts) but the editor path serves the stored bytes as-is,
 * so a STAFF user who can create an agenda item could store an event handler
 * and have it run in a SUPERUSER's browser the next time they opened the
 * editor. Sanitizing on write means the database never holds that payload,
 * which fixes existing render sites and any added later.
 *
 * Keep this in sync with the extensions configured in
 * src/components/rich-text-editor.tsx (StarterKit + Underline + TextAlign +
 * TableKit). Adding an editor extension that emits a new tag means adding the
 * tag here, or it will be stripped on save.
 */
export const RICH_TEXT_STORAGE_SANITIZE_OPTS: sanitizeHtmlLib.IOptions = {
  allowedTags: [
    // StarterKit blocks and marks
    "p", "br", "hr", "blockquote", "pre", "code",
    "h1", "h2", "h3", "h4", "h5", "h6",
    "ul", "ol", "li",
    "b", "strong", "i", "em", "u", "s", "strike", "del",
    "a",
    // TableKit
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "colgroup", "col",
    // Inline wrapper TipTap uses for some marks
    "span",
  ],
  allowedAttributes: {
    a: ["href", "target", "rel"],
    // colwidth is TipTap's own column-sizing attribute.
    td: ["colspan", "rowspan", "colwidth", "data-label", "style"],
    th: ["colspan", "rowspan", "colwidth", "scope", "style"],
    col: ["style"],
    p: ["style"],
    ul: ["style"], ol: ["style"],
    h1: ["style"], h2: ["style"], h3: ["style"],
    h4: ["style"], h5: ["style"], h6: ["style"],
    span: ["style"],
  },
  // TextAlign writes `style="text-align: center"`. Allowing the style
  // attribute wholesale would re-open an injection surface, so only these
  // properties survive, and only with these values.
  allowedStyles: {
    "*": {
      "text-align": [/^(left|right|center|justify)$/],
      width: [/^\d+(?:\.\d+)?(px|%|em|rem)$/],
      // The finalized-minutes Indent extension: half-inch steps, capped.
      "margin-left": [/^\d+(?:\.\d+)?in$/],
    },
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesAppliedToAttributes: ["href"],
  // Anything not listed above is dropped tag-and-all rather than escaped into
  // visible text, so a stripped <script> leaves no artifact on the page.
  disallowedTagsMode: "discard",
};

export function sanitizeDescription(html: string): string {
  return sanitizeHtmlLib(html, DESCRIPTION_SANITIZE_OPTS);
}

/**
 * Wrap AI-generated plain prose (no markdown, per the item_summary prompt)
 * into paragraph HTML so it can be stored in a rich-text field alongside
 * TipTap-authored content. Blank lines split paragraphs; a lone run of text
 * becomes a single <p>. Entities are escaped since the model's output is
 * untrusted-format plain text, not HTML.
 */
export function plainTextToParagraphHtml(text: string): string {
  const escape = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (paragraphs.length === 0) return "";
  return paragraphs.map((p) => `<p>${escape(p).replace(/\n/g, "<br>")}</p>`).join("");
}

/**
 * Like `plainTextToParagraphHtml`, but lines starting with "- " (or "• ",
 * "* ") become list items. For the item summary prompt, which asks for an
 * opening sentence followed by bullets. Separate from the paragraph wrapper
 * on purpose: the review workflows also use that one, and a stray "- " line in
 * a review should stay as written.
 */
export function bulletedTextToHtml(text: string): string {
  const escape = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const bullet = /^\s*[-•*]\s+(.*)$/;
  const out: string[] = [];
  let prose: string[] = [];
  let items: string[] = [];
  const flushProse = () => {
    if (prose.length > 0) out.push(`<p>${prose.map(escape).join("<br>")}</p>`);
    prose = [];
  };
  const flushItems = () => {
    if (items.length > 0) out.push(`<ul>${items.map((i) => `<li><p>${escape(i)}</p></li>`).join("")}</ul>`);
    items = [];
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") {
      flushProse();
      flushItems();
      continue;
    }
    const m = bullet.exec(line);
    if (m && m[1].trim()) {
      flushProse();
      items.push(m[1].trim());
    } else {
      flushItems();
      prose.push(line);
    }
  }
  flushProse();
  flushItems();
  return out.join("");
}

/**
 * Sanitize rich text on its way into the database. Returns the input unchanged
 * when it is null/undefined so callers can pass optional fields straight
 * through.
 */
export function sanitizeRichTextForStorage(html: string): string;
export function sanitizeRichTextForStorage(html: null | undefined): null | undefined;
export function sanitizeRichTextForStorage(
  html: string | null | undefined
): string | null | undefined;
export function sanitizeRichTextForStorage(
  html: string | null | undefined
): string | null | undefined {
  if (html === null || html === undefined) return html;
  return sanitizeHtmlLib(html, RICH_TEXT_STORAGE_SANITIZE_OPTS);
}
