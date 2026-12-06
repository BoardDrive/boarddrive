/**
 * Carries "show me the words this Quality Review finding is about" from the
 * panel to the item editor it navigates to.
 *
 * The panel is mounted once in the root layout and opening an item is a client
 * route change, so a module-level note survives the hop without putting
 * district text in the URL. It is read once and erased, like `takeItemIsNew`:
 * a reload or any other way of reaching the item shows no highlight.
 *
 * Plain inputs (title, recommended action) are selected, which the browser
 * paints itself. Rich text (description, private note) is painted with the CSS
 * Custom Highlight API over the editor's rendered text, never by editing the
 * document, so nothing can be saved by accident. Browsers without that API just
 * get no paint.
 *
 * The `::highlight(qr-fix)` rule lives here and not in globals.css: the build's
 * CSS parser (lightningcss) does not know `::highlight()` and warns on every
 * parse of that file, which in dev is every hot reload. Only a browser that has
 * the Highlight API can paint it anyway, so it is installed from here, as a
 * constructed stylesheet, the first time a highlight is painted.
 */

export const HIGHLIGHT_NAME = "qr-fix";

/** The item-page fields a spelling fix can name and the editor actually shows. */
export type HighlightField = "title" | "description" | "recommendedAction" | "aiSummary";

export interface PendingHighlight {
  itemId: string;
  field: HighlightField;
  /** Exact text the finding quotes as wrong. */
  finds: string[];
}

const HIGHLIGHTABLE: readonly string[] = ["title", "description", "recommendedAction", "aiSummary"];

let pending: PendingHighlight | null = null;

/** The paint for a highlighted word. Colours are the app's own warning tokens. */
const HIGHLIGHT_CSS = `::highlight(${HIGHLIGHT_NAME}) {
  background-color: var(--warning-bg);
  color: var(--warning);
  text-decoration: underline wavy var(--warning);
}`;

let styleInstalled = false;

/** Adds the highlight's rule to the document once. A constructed sheet, so no inline <style> for a CSP to refuse. */
function ensureHighlightStyle() {
  if (styleInstalled || typeof CSSStyleSheet === "undefined" || !("adoptedStyleSheets" in document)) return;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(HIGHLIGHT_CSS);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    styleInstalled = true;
  } catch {
    // No paint is the documented fallback.
  }
}

export function isHighlightField(field: string): field is HighlightField {
  return HIGHLIGHTABLE.includes(field);
}

export function setPendingHighlight(next: PendingHighlight) {
  pending = next;
}

/** The note for this item, erased as it is read; a note for another item is dropped. */
export function takePendingHighlight(itemId: string): PendingHighlight | null {
  const note = pending;
  pending = null;
  return note && note.itemId === itemId ? note : null;
}

/** Selects the first quoted text inside an <input>/<textarea>. True when found. */
export function selectInField(
  el: HTMLInputElement | HTMLTextAreaElement | null,
  finds: string[]
): boolean {
  if (!el) return false;
  for (const find of finds) {
    const at = find ? el.value.indexOf(find) : -1;
    if (at < 0) continue;
    el.focus({ preventScroll: true });
    el.setSelectionRange(at, at + find.length);
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    return true;
  }
  return false;
}

/** Every [start, end) offset where any of `finds` occurs in `text`. */
export function findOffsets(text: string, finds: string[]): [number, number][] {
  const out: [number, number][] = [];
  for (const find of finds) {
    if (!find) continue;
    for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + find.length)) {
      out.push([at, at + find.length]);
    }
  }
  return out;
}

/** Paints every occurrence of the quoted text inside a rendered editor. True when any was found. */
export function highlightInEditor(root: Element | null, finds: string[]): boolean {
  if (!root || typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined") {
    return false;
  }
  const nodes: { node: Text; start: number }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = "";
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push({ node: n as Text, start: text.length });
    text += n.nodeValue ?? "";
  }

  const ranges: Range[] = [];
  for (const [from, to] of findOffsets(text, finds)) {
    const first = [...nodes].reverse().find((n) => n.start <= from);
    const last = [...nodes].reverse().find((n) => n.start < to);
    if (!first || !last) continue;
    const range = document.createRange();
    range.setStart(first.node, from - first.start);
    range.setEnd(last.node, to - last.start);
    ranges.push(range);
  }
  if (ranges.length === 0) return false;

  ensureHighlightStyle();
  CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(...ranges));
  const target = ranges[0]!.startContainer.parentElement;
  target?.scrollIntoView({ block: "center", behavior: "smooth" });
  return true;
}

export function clearHighlight() {
  if (typeof CSS !== "undefined" && "highlights" in CSS) CSS.highlights.delete(HIGHLIGHT_NAME);
}
