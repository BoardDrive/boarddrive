import ThinkingLogo from "@/components/thinking-logo";

/**
 * BoardDrive's folder, animated, for loading states — the one name every
 * caller imports, so a new look is a change here and not at a dozen call sites.
 *
 * The size picks the animation, because the two read at different scales:
 *
 *   up to SMALL_MAX_PX   `dots` — the three window buttons pop in turn. The
 *                        folder's detail is too small to bounce at ~24px (the
 *                        help assistant and the Library draw it inline in a
 *                        chat bubble), but the buttons still read.
 *   larger               `bounce` — the folder bounces over a shadow, for
 *                        dialogs, panels and the route spinner.
 *
 * Both are SVGs in public/ drawn as <img> (see ThinkingLogo), so they cannot be
 * broken by a transformed ancestor and handle `prefers-reduced-motion`
 * themselves. `size` is the folder's width in px; the bounce adds headroom
 * above it.
 */
const SMALL_MAX_PX = 32;

export default function BoardDriveLoader({
  size = 48,
  className = "",
  label = "Loading",
}: {
  /** Folder width in px. */
  size?: number;
  className?: string;
  label?: string;
}) {
  return (
    <ThinkingLogo
      kind={size <= SMALL_MAX_PX ? "dots" : "bounce"}
      size={size}
      className={className}
      label={label}
    />
  );
}
