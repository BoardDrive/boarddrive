import { ScrollText } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Minutes-cycle step glyph for the Tools menu (capture, draft, finalize).
 * Lucide `ScrollText` with a corner step badge — one pattern everywhere the
 * minutes 1–3 icons appear in a tight icon slot. Colour follows the row
 * (`currentColor`), same as the lucide glyphs beside it.
 */
export function NumberedDocIcon({
  step,
  className,
  /** When the parent control already names the action (e.g. a labelled button). */
  decorative,
  /** Match the glyphs beside it: the Tools menu draws its lucide icons at 1.5. */
  strokeWidth = 1.75,
}: {
  step: number;
  className?: string;
  decorative?: boolean;
  strokeWidth?: number;
}) {
  return (
    <span
      className={cn("relative inline-block size-7", className)}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : `Minutes, step ${step}`}
    >
      <ScrollText className="size-full" strokeWidth={strokeWidth} aria-hidden />
      {/* Badge fill uses currentColor on its own node so the digit's
          contrasting colour doesn't steal the background. */}
      <span
        className="absolute -right-1.5 -bottom-1.5 flex h-4 min-w-4 items-center justify-center rounded-lg bg-current px-0.5"
        aria-hidden
      >
        {/* Digits sit high in their line box (no descenders), so nudge down to centre
            them optically in the badge. */}
        <span className="translate-y-px text-[11px] leading-none font-semibold text-[var(--card)]">
          {step}
        </span>
      </span>
    </span>
  );
}
