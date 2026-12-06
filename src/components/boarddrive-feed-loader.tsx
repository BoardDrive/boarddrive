import ThinkingLogo from "@/components/thinking-logo";

/**
 * The folder with its papers rising out in a wave — "working through a batch"
 * where `BoardDriveLoader` says "busy". Use it for waits that are a sequence of
 * things (uploads, attachments being read, a script being written), not for a
 * route load.
 *
 * It is the `papers` animation (see ThinkingLogo): front sheet first, then the
 * ones behind it, one 1.6s loop. `size` is the folder's width, and the box is
 * square, so it drops into the same 64px slot the done-state check uses.
 */
export default function BoardDriveFeedLoader({
  size = 48,
  className = "",
  label = "Working",
}: {
  size?: number;
  className?: string;
  label?: string;
}) {
  return <ThinkingLogo kind="papers" size={size} className={className} label={label} />;
}
