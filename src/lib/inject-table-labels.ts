"use client";

// Walk every <table> in the supplied HTML, copy each column's header text
// (from `<thead> <th>` or the first row's `<th>` cells) onto the matching
// `<td>` cells as a `data-label` attribute. The mobile card layout in
// globals.css (`@media (max-width: 640px)`) renders that label above each
// value, so users can tell which column a value belongs to once the table
// has collapsed into one card per row.
//
// Done as a pure HTML → HTML transform (rather than a post-mount DOM
// mutation) so the attribute is part of the string React renders. That way
// it survives re-renders, works regardless of which client component
// renders the description, and doesn't depend on a useEffect firing.
export function injectTableLabels(html: string): string {
  if (typeof window === "undefined" || !html.includes("<table")) return html;

  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  doc.body.querySelectorAll("table").forEach((tbl) => {
    const headerCells = tbl.querySelectorAll<HTMLTableCellElement>(
      "thead th, tr:first-child th"
    );
    if (!headerCells.length) return;
    const headers = Array.from(headerCells).map((th) =>
      (th.textContent || "").trim()
    );
    tbl.querySelectorAll("tr").forEach((tr) => {
      Array.from(tr.querySelectorAll("td")).forEach((td, i) => {
        if (headers[i]) td.setAttribute("data-label", headers[i]);
      });
    });
  });

  return doc.body.innerHTML;
}
