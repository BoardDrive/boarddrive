"use client";

import { useState, useEffect, useRef } from "react";

export function HelpTooltip({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  return (
    <span ref={ref} className="relative inline-flex" style={{ verticalAlign: "middle" }}>
      <span
        role="button"
        tabIndex={0}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setOpen((v) => !v)}
        className="inline-flex items-center justify-center rounded-full select-none"
        style={{
          width: 15,
          height: 15,
          background: open ? "var(--primary-700)" : "var(--primary-600)",
          color: "#fff",
          fontSize: "0.5625rem",
          fontWeight: 700,
          letterSpacing: 0,
          lineHeight: 1,
          flexShrink: 0,
          cursor: "pointer",
        }}
      >
        ?
      </span>
      {open && (
        <span
          className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-50"
          style={{ width: 240 }}
        >
          <span
            className="block rounded-lg px-3 py-2 text-white"
            style={{
              background: "var(--primary-900)",
              fontSize: "0.8rem",
              lineHeight: "1.5",
              boxShadow: "0 4px 16px rgba(0,0,0,0.18)",
            }}
          >
            {text}
          </span>
          <span
            className="block mx-auto"
            style={{
              width: 0,
              height: 0,
              borderLeft: "5px solid transparent",
              borderRight: "5px solid transparent",
              borderTop: "5px solid var(--primary-900)",
            }}
          />
        </span>
      )}
    </span>
  );
}
