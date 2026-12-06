"use client";

/**
 * BoardDrive's flat folder icon, animated for page loads.
 *
 * Geometry is the chunky small-icon mark (logo/small/icon-g-chunky-noface.svg,
 * viewBox 0 0 640 560): a navy folder, a white band under the tab, and three
 * browser-window buttons on the tab. The buttons "count" like loading dots —
 * red, then yellow, then green light up 0.2s apart, hold together, and go dark
 * in the same order — while the folder bobs over a soft shadow. One 2s loop.
 *
 * Motion split, for the same reason BoardDriveLoader documents: CSS transforms
 * on SVG descendants are unreliable under a transformed ancestor (dialogs that
 * centre with translate(-50%, -50%)), so
 *   - the bob is a CSS transform on the HTML wrapper span (safe),
 *   - the little size "pop" as each button lights is SMIL on its `r`,
 *   - the button fades are CSS opacity.
 * Keyframes live in globals.css (`.bd-flat-loader-*`).
 *
 * `prefers-reduced-motion` drops the SMIL pop here and the bob/shadow in CSS,
 * keeping only the button fades (opacity is vestibular-safe; travel is not).
 *
 * The colours are fixed brand values, not `currentColor`: this is the app-icon
 * mark, and the traffic-light buttons are the point of it.
 */

import { useSyncExternalStore } from "react";

const FOLDER_PATH =
  "M60 0 H230 Q262 0 278 30 L290 52 Q298 66 316 66 H580 Q640 66 640 126 V500 Q640 560 580 560 H60 Q0 560 0 500 V60 Q0 0 60 0 Z";

/** cx, colour, and the SMIL keyTimes that line each pop up with its CSS delay. */
const BUTTONS = [
  { cx: 72, fill: "#ec4b48", values: "26;30;26;26", keyTimes: "0;0.06;0.16;1" },
  { cx: 145, fill: "#f5bd2e", values: "26;26;30;26;26", keyTimes: "0;0.1;0.16;0.26;1" },
  { cx: 218, fill: "#35a853", values: "26;26;30;26;26", keyTimes: "0;0.2;0.26;0.36;1" },
] as const;

function subscribeReducedMotion(onChange: () => void) {
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

function reducedMotionSnapshot() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function usePrefersReducedMotion() {
  return useSyncExternalStore(subscribeReducedMotion, reducedMotionSnapshot, () => false);
}

export default function BoardDriveFlatLoader({
  size = 56,
  className = "",
  label = "Loading",
}: {
  /** Folder width in px. Height follows the 640×560 viewBox, plus shadow room. */
  size?: number;
  className?: string;
  label?: string;
}) {
  const reduceMotion = usePrefersReducedMotion();

  return (
    <span
      className={`bd-flat-loader ${className}`}
      style={{ width: size }}
      role="status"
      aria-label={label}
    >
      <span className="bd-flat-loader-shadow" aria-hidden="true" />
      <span className="bd-flat-loader-bob" aria-hidden="true">
        <svg className="bd-flat-loader-svg" viewBox="0 0 640 560" width={size} height={(size * 560) / 640}>
          <path fill="#1a365d" d={FOLDER_PATH} />
          <rect x="0" y="150" width="640" height="34" fill="#fff" />
          {BUTTONS.map((b) => (
            <circle key={b.cx} className="bd-flat-loader-dot" cx={b.cx} cy="80" r="26" fill={b.fill}>
              {!reduceMotion && (
                <animate
                  attributeName="r"
                  values={b.values}
                  keyTimes={b.keyTimes}
                  dur="2s"
                  repeatCount="indefinite"
                />
              )}
            </circle>
          ))}
        </svg>
      </span>
    </span>
  );
}
