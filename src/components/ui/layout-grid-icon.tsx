"use client";

import { cn } from "@/lib/utils";

/**
 * Dashboard nav glyph: four tiles that shuffle one place clockwise on hover.
 *
 * This was the one nav icon animated with framer-motion, and it was the only
 * reason framer reached the root layout's chunk — about 33 kB gzipped on every
 * cold page load, the login screen included, to animate four rectangles on
 * hover. Every other nav glyph (archive, library, settings, command, help,
 * logout) already animates from CSS keyframes hung off `[data-nav-row]:hover`
 * in globals.css, so this now does the same thing the same way rather than
 * carrying an animation runtime for one effect.
 *
 * The motion is unchanged: the same four translations over the same 0.8s
 * ease-in-out, holding at the midpoint between 40% and 60% exactly as the
 * framer keyframe `times` did. Hovering the whole row still plays it, because
 * the CSS trigger is the row rather than the glyph — which is also what the
 * removed JS listeners were reproducing by hand.
 *
 * Reduced motion is now respected too; the framer version ignored it.
 */
function NavLayoutGridIcon({ className }: { className?: string }) {
  return (
    <span className={cn("nav-icon nav-icon-dashboard inline-flex", className)}>
      {/* `flex`, not `inline-flex`: an inline-level box here sits on the
          parent's text baseline, so the line box adds the font's descender
          space underneath and the wrapper measures taller than the 20px glyph.
          In a `h-12 items-center` nav row that surplus is all below the icon,
          which lifts it off centre against its label — every other nav icon is
          a bare <svg>, which Preflight already makes `display: block`. */}
      <div className="flex items-center justify-center">
        <svg
          fill="none"
          height={20}
          width={20}
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          viewBox="0 0 24 24"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <rect height="7" rx="1" width="7" x="3" y="3" />
          <rect height="7" rx="1" width="7" x="14" y="3" />
          <rect height="7" rx="1" width="7" x="14" y="14" />
          <rect height="7" rx="1" width="7" x="3" y="14" />
        </svg>
      </div>
    </span>
  );
}

export { NavLayoutGridIcon };
