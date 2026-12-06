"use client";

import { useMemo, type CSSProperties, type Ref } from "react";
import { injectTableLabels } from "@/lib/inject-table-labels";

interface DescriptionViewProps {
  html: string;
  className?: string;
  style?: CSSProperties;
  /** Forwarded to the rendering div so callers can measure it (e.g. line clamp). */
  ref?: Ref<HTMLDivElement>;
}

// Read-only HTML renderer for description content. Bakes column-header
// labels into each <td> as `data-label` so the mobile card layout
// (globals.css `@media (max-width: 640px)`) can show "HEADER\nvalue" via
// the CSS ::before. Doing it as a string transform (rather than a useEffect
// DOM mutation) means the attribute is part of the HTML React renders and
// survives any re-render that re-applies innerHTML.
//
// `html` MUST already be sanitized — this injects it verbatim. It is not
// sanitized here because sanitize-html is ~92 kB gzipped and this component
// renders on the public agenda, which anonymous visitors load. Both supply
// routes handle it server-side instead:
//
//   viewer  — sanitizeSectionForViewer() in src/lib/db/queries.ts
//   editor  — sanitizeSectionForEditor() in the same file, plus sanitization
//             on write in the item and section routes
//
// A new caller that sources description HTML from anywhere else has to
// sanitize it before passing it in.
export default function DescriptionView({ html, className, style, ref }: DescriptionViewProps) {
  const labeled = useMemo(() => injectTableLabels(html), [html]);

  return (
    <div
      ref={ref}
      className={`description-viewer ${className ?? ""}`}
      style={style}
      dangerouslySetInnerHTML={{ __html: labeled }}
    />
  );
}
