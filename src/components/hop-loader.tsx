import ThinkingLogo from "@/components/thinking-logo";

/**
 * The folder hopping across a wide track and back, for a named background job
 * that is going to take a while.
 *
 * It is the `bounce-wide` animation (see ThinkingLogo): three hops each way,
 * leaning into the direction of travel, over a shadow that follows it. The
 * track is a fixed 240px wide (never wider than its container), which draws
 * the folder about 80px across. The caption below is what a screen reader
 * hears, announced once via `role="status"` when the run starts.
 *
 * Callers supply their own surround. The AI Minutes tile draws a bordered
 * card, because it replaces one; the review shelves draw it bare on the panel
 * background, because a bordered tile inside a 440px panel reads as a second
 * card rather than as the panel working.
 */
export default function HopLoader({
  caption,
  sub,
  className,
}: {
  /** Set like a download tile's title. No ellipsis — the motion says "working". */
  caption: string;
  /** Optional second line, e.g. a streamed count or a "you can leave" note. */
  sub?: string;
  className?: string;
}) {
  return (
    <div className={className}>
      {/* The caption below carries the announcement; the hop is decoration. */}
      <div aria-hidden="true" className="flex justify-center">
        <ThinkingLogo kind="bounce-wide" size={240} label={caption} />
      </div>
      <p
        role="status"
        className="mt-2 text-center text-[1.0625rem] font-[680] leading-tight tracking-[-0.025em] text-text"
        style={{ fontFamily: "var(--font-display)" }}
      >
        {caption}
      </p>
      {sub && <p className="mt-1.5 text-center text-sm text-text-muted">{sub}</p>}
    </div>
  );
}
