"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

const AMBER = "255,185,42";

/**
 * A pulsing amber dot on one `data-tour` control — the Meeting Guide's way of
 * saying "start here" on the dashboard, before a new district has opened the
 * guide (meeting-guide-mount.tsx). Purely decorative and click-through: the
 * control under it is the real affordance.
 *
 * Follows the control through scrolls, resizes and late renders by reading its
 * position every frame while mounted; that is one getBoundingClientRect per
 * frame for as long as a new district sits on its dashboard, and nothing after.
 */
export default function MeetingGuideBeacon({ target }: { target: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      let next: { x: number; y: number } | null = null;
      for (const el of document.querySelectorAll(`[data-tour="${target}"]`)) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          next = { x: r.right, y: r.top };
          break;
        }
      }
      setAt((prev) =>
        prev?.x === next?.x && prev?.y === next?.y ? prev : next
      );
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target]);

  if (!at) return null;
  return createPortal(
    <span
      aria-hidden
      className="pointer-events-none fixed z-40 size-3.5 rounded-full motion-safe:animate-[meeting-guide-beacon_1.6s_ease-out_infinite]"
      style={{
        left: at.x - 7,
        top: at.y - 7,
        background: `rgb(${AMBER})`,
        boxShadow: `0 0 0 4px rgba(${AMBER},0.3)`,
      }}
    >
      <style>{`
        @keyframes meeting-guide-beacon {
          0% { box-shadow: 0 0 0 0 rgba(${AMBER},0.55); }
          70% { box-shadow: 0 0 0 12px rgba(${AMBER},0); }
          100% { box-shadow: 0 0 0 0 rgba(${AMBER},0); }
        }
      `}</style>
    </span>,
    document.body
  );
}
