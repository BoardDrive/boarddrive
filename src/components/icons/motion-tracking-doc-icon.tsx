import type { SVGProps } from "react";

/**
 * Motion Tracking (pdf) glyph for the Tools menu: Lucide `file` outline with
 * a compact `list-checks` checklist in the body — paper vote tallies, not a
 * bare todo list. Colour follows the row (`currentColor`).
 */
export function MotionTrackingDocIcon({
  className,
  strokeWidth = 1.5,
  ...props
}: SVGProps<SVGSVGElement> & { strokeWidth?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      {...props}
    >
      {/* Lucide `file` */}
      <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
      <path d="M14 2v5a1 1 0 0 0 1 1h5" />
      {/* Compact list-checks inside the page body (checks on 1st + 3rd rows) */}
      <path d="m7 10.5 1 1 2-2" />
      <path d="M12.5 10.5H17" />
      <path d="M12.5 14.25H17" />
      <path d="m7 17.5 1 1 2-2" />
      <path d="M12.5 18H17" />
    </svg>
  );
}
