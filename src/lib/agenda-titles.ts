// Server-safe agenda title utilities. Used by both the client editor
// (agenda-editor.tsx re-exports these) and the server-side apply-template
// route, so it can't be marked "use client".

// Spreadsheet-style: 0→A, 25→Z, 26→AA, 27→AB, 51→AZ, 52→BA, ...
// Required because a section can have more than 26 items after cross-section
// moves; the prior single-letter form produced "[" / "\\" / "]" past index 25.
export function toAlpha(i: number): string {
  let result = "";
  let n = i;
  while (n >= 0) {
    result = String.fromCharCode(65 + (n % 26)) + result;
    n = Math.floor(n / 26) - 1;
  }
  return result;
}

// Split "1. Opening", "1.0 Opening", or "A. Roll Call" / "AA. Foo" into
// { prefix, name }.
export function splitTitle(title: string): { prefix: string; name: string } {
  let match = title.match(/^(\d+)\.\d+\s+(.*)/);
  if (match) return { prefix: match[1], name: match[2] };
  match = title.match(/^(\d+)\.\s+(.*)/);
  if (match) return { prefix: match[1], name: match[2] };
  match = title.match(/^([A-Z]+)\.\s+(.*)/);
  if (match) return { prefix: match[1], name: match[2] };
  return { prefix: "", name: title };
}

/**
 * The name to store when a caller sends `incoming` for a row whose stored
 * title is `stored`, or `undefined` when the name is unchanged. The editors
 * resend the title on every autosave, so this is what tells a rename (which
 * needs a renumber pass) from a description edit (which does not). Prefixes
 * are ignored on both sides: the letter or number is always re-derived.
 */
export function renamedTitle(incoming: unknown, stored: string): string | undefined {
  if (typeof incoming !== "string") return undefined;
  const name = splitTitle(incoming).name;
  return name === splitTitle(stored).name ? undefined : name;
}

/**
 * An item's title with its section number prepended to its letter:
 * section "1. Opening" + item "A. Roll Call" → "1-A. Roll Call". Minutes are
 * read as one list, and a bare "A." repeats in every section. Returns the
 * item title unchanged when either half has no prefix to combine.
 */
export function sectionItemLabel(sectionTitle: string, itemTitle: string): string {
  const sectionNumber = splitTitle(sectionTitle).prefix;
  const { prefix: letter, name } = splitTitle(itemTitle);
  if (/^\d+$/.test(sectionNumber) && /^[A-Z]+$/.test(letter)) {
    return `${sectionNumber}-${letter}. ${name}`;
  }
  return itemTitle;
}

export function badgeLabel(prefix: string): string {
  return prefix.match(/^\d+/)?.[0] ?? prefix.replace(/\.$/, "");
}

// Renumber sections "1. X", "2. Y" and items within "A. Foo", "B. Bar".
export function renumberTitles<
  I extends { title: string },
  S extends { title: string; sortOrder: number; items: I[] }
>(sections: S[]): S[] {
  return sections.map((s, i) => ({
    ...s,
    sortOrder: i + 1,
    title: `${i + 1}. ${splitTitle(s.title).name}`,
    items: s.items.map((item, j) => ({
      ...item,
      title: `${toAlpha(j)}. ${splitTitle(item.title).name}`,
    })),
  }));
}
