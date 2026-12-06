"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useIsMobile } from "@/lib/use-is-mobile";

/** Props the caller must spread onto whichever element renders the body. */
interface BodyProps {
  ref: (node: HTMLElement | null) => void;
  style: CSSProperties;
  className?: string;
}

/**
 * Five-line clamp with a "read more…" toggle, on mobile only. Desktop has the
 * room to show the whole thing, and clamping there produced a control that
 * never had anything to reveal.
 *
 * The body is a render prop because the two call sites render different
 * elements: description HTML via <DescriptionView>, and plain-text AI summaries
 * via <p>. Everything else — the measurement effect, the clamp styles, and both
 * buttons — used to be duplicated verbatim between them.
 */
export default function Expandable({
  contentKey,
  fontSize,
  className,
  children,
}: {
  /** Whatever changes the rendered height; re-measures overflow when it changes. */
  contentKey: string;
  fontSize: string;
  className?: string;
  children: (props: BodyProps) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const isMobile = useIsMobile();
  // State rather than a ref: the measurement effect has to re-run once the node
  // exists, and a ref assignment wouldn't wake it.
  const [node, setNode] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!isMobile || expanded || !node) return;
    const measure = () => setOverflows(node.scrollHeight > node.clientHeight + 2);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [node, contentKey, expanded, isMobile]);

  const clamp = isMobile && !expanded;

  return (
    <div>
      {children({
        ref: setNode,
        className,
        style: {
          color: "var(--text-reading)",
          fontSize,
          lineHeight: "1.68",
          margin: 0,
          ...(clamp
            ? {
                display: "-webkit-box",
                WebkitLineClamp: 5,
                WebkitBoxOrient: "vertical" as const,
                overflow: "hidden",
              }
            : {}),
        },
      })}
      {isMobile && overflows && (
        <button
          onClick={() => setExpanded((v) => !v)}
          className="mt-1"
          style={{ color: "var(--primary-600)", fontSize, fontWeight: 500 }}
        >
          {expanded ? "show less" : "read more…"}
        </button>
      )}
    </div>
  );
}
