/**
 * The animated BoardDrive logo, for every "working" state in the app.
 *
 * Each animation is a standalone SVG in public/ (CSS keyframes inside the
 * file, `prefers-reduced-motion` handled there), drawn as a plain <img>. That
 * matters for the same reason the old folder loaders were split into HTML and
 * SVG parts: an <img> is its own document, so the animation cannot be broken
 * by a transformed ancestor — dialogs that centre with
 * translate(-50%, -50%) included.
 *
 *   dots         the three window buttons pop in turn — the one that still
 *                reads at ~24px, so it is the small / inline mark.
 *   bounce       the folder bounces over a shadow — the dialog and page mark.
 *   papers       the sheets rise out of the folder in a wave — a batch of
 *                files being worked through (uploads, scripts).
 *   bounce-wide  the folder hops across a wide canvas and back — a named
 *                background job that is going to take a while.
 *   flap         the flap tilts open as the papers lift (not used yet).
 *
 * `size` is the box's width. Every file draws the folder to the full width of
 * its canvas except `bounce-wide`, whose canvas is about three folders wide,
 * so there `size` is the whole track. Height follows the canvas, headroom for
 * the bounce included, so the box is the right size before the SVG decodes.
 */

type ThinkingKind = "dots" | "papers" | "flap" | "bounce" | "bounce-wide";

const ART: Record<ThinkingKind, { src: string; width: number; height: number }> = {
  dots: { src: "/boarddrive-thinking-dots.svg", width: 872, height: 872 },
  papers: { src: "/boarddrive-thinking-papers.svg", width: 872, height: 872 },
  flap: { src: "/boarddrive-thinking-flap.svg", width: 872, height: 872 },
  bounce: { src: "/boarddrive-thinking-bounce.svg", width: 872, height: 1090 },
  "bounce-wide": { src: "/boarddrive-thinking-bounce-wide.svg", width: 2600, height: 1090 },
};

export default function ThinkingLogo({
  kind,
  size,
  className = "",
  label = "Loading",
  priority = false,
  bootAsset = false,
}: {
  kind: ThinkingKind;
  /** Box width: px number or any CSS length. Never wider than its container. */
  size: number | string;
  className?: string;
  label?: string;
  /** Fetch the SVG ahead of other images — for the cold-load screen, where it is the only thing painted. */
  priority?: boolean;
  /**
   * Use the service worker's cached copy (`?boot=1`, the URL public/boot-loader.html
   * loads). Only AppBootLoader sets this: it takes over from that page on a cold
   * start, and asking for the plain URL there meant a second download, during
   * which the mark blinked out and the browser drew a broken-image placeholder.
   */
  bootAsset?: boolean;
}) {
  const art = ART[kind];
  const src = bootAsset ? `${art.src}?boot=1` : art.src;
  return (
    <span
      className={`inline-block shrink-0 leading-[0] ${className}`}
      style={{ width: size, maxWidth: "100%", aspectRatio: `${art.width} / ${art.height}` }}
      role="status"
      aria-label={label}
    >
      {/* Plain <img>: an already-sized static asset that animates itself —
          /_next/image would add nothing, and could flatten the animation. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt=""
        width={art.width}
        height={art.height}
        draggable={false}
        fetchPriority={priority ? "high" : undefined}
        className="block h-full w-full"
      />
    </span>
  );
}
