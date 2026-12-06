"use client";

import { useState, useEffect, type CSSProperties } from "react";
import { Type } from "lucide-react";
import {
  MIN_FONT_SCALE as MIN_SCALE,
  MAX_FONT_SCALE as MAX_SCALE,
  FONT_SCALE_STEP as STEP_SCALE,
  DEFAULT_FONT_SCALE,
  readFontScale,
  setDocumentFontScale,
  applyFontScale,
} from "@/lib/font-size";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** Where 1× sits on the track, as a 0–100% left offset. */
const DEFAULT_TICK_PCT =
  ((DEFAULT_FONT_SCALE - MIN_SCALE) / (MAX_SCALE - MIN_SCALE)) * 100;

const T_SMALL = 12;
const T_LARGE = 20;

/** Drawn serif T (not a webfont). System Georgia/serif names map to a sans
 *  CJK face on some Linux fontconfigs, so a letter-T never actually serif'd. */
function SerifT({ size }: { size: typeof T_SMALL | typeof T_LARGE }) {
  return (
    <Type
      aria-hidden
      style={{ width: size, height: size }}
      strokeWidth={size <= T_SMALL ? 2.4 : 1.75}
    />
  );
}

/**
 * Small T — scrubber — large T.
 *
 * The large T is the same 20px serif Type mark as the collapsed-rail trigger.
 * Sized in px on purpose: this control writes `font-size` on <html>, and rem
 * (including Tailwind spacing) follows that root. If the scrubber itself used
 * rem, dragging it larger would also grow the scrubber — the one UI that
 * should stay put while the page text changes.
 */
/**
 * Exported so other readers of the same preference (the immersive agenda
 * viewer's own sidebar) can render the identical control — same icons, same
 * geometry — while the parent owns apply/subscribe against `@/lib/font-size`.
 * See FontSizeControl below for the self-contained version most callers want.
 */
export function FontSizeSlider({
  scale,
  onChange,
  fg = "var(--nav-fg)",
  track = "color-mix(in srgb, var(--nav-fg) 28%, transparent)",
  className,
}: {
  scale: number;
  onChange: (scale: number) => void;
  fg?: string;
  track?: string;
  className?: string;
}) {
  const pct = Math.round(scale * 100);

  return (
    <div
      className={className ?? "flex items-center"}
      style={{ color: fg, gap: 8, padding: "6px 8px" }}
    >
      <button
        type="button"
        onClick={() => onChange(scale - STEP_SCALE)}
        disabled={scale <= MIN_SCALE}
        className="flex shrink-0 items-center justify-center rounded-md leading-none transition-opacity hover:bg-[var(--nav-hover-bg)] disabled:opacity-30 disabled:hover:bg-transparent"
        style={{ width: 28, height: 28, color: fg }}
        aria-label="Decrease text size"
      >
        <SerifT size={T_SMALL} />
      </button>
      <div className="font-size-slider-wrap relative min-w-0 flex-1">
        {/* Tick at 100% so the reader can find default without fishing.
            pointer-events:none — the range still owns the click/drag. */}
        <span
          aria-hidden
          className="font-size-slider-default-tick"
          style={
            {
              /* Match the thumb's travel (inset by half thumb width), not
                 raw track %, so the tick sits under the knob at 100%. */
              left: `calc(${DEFAULT_TICK_PCT / 100} * (100% - 14px) + 7px)`,
            } as CSSProperties
          }
          title="Default"
        />
        <input
          type="range"
          min={MIN_SCALE}
          max={MAX_SCALE}
          step={STEP_SCALE}
          value={scale}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          onDoubleClick={() => onChange(DEFAULT_FONT_SCALE)}
          aria-label={`Text size ${pct}%`}
          aria-valuemin={MIN_SCALE * 100}
          aria-valuemax={MAX_SCALE * 100}
          aria-valuenow={pct}
          aria-valuetext={`${pct}%`}
          title={`${pct}% — double-click to reset to default`}
          className="font-size-slider w-full"
          style={
            {
              "--font-size-slider-fg": fg,
              "--font-size-slider-track": track,
            } as CSSProperties
          }
        />
      </div>
      <button
        type="button"
        onClick={() => onChange(scale + STEP_SCALE)}
        disabled={scale >= MAX_SCALE}
        className="flex shrink-0 items-center justify-center rounded-md leading-none transition-opacity hover:bg-[var(--nav-hover-bg)] disabled:opacity-30 disabled:hover:bg-transparent"
        style={{ width: 28, height: 28, color: fg }}
        aria-label="Increase text size"
      >
        <SerifT size={T_LARGE} />
      </button>
    </div>
  );
}

export default function FontSizeControl({ railMode = false }: { railMode?: boolean }) {
  const [scale, setScale] = useState(1);

  useEffect(() => {
    // Only touches the document when a valid preference exists — restoring a
    // default of 1x would pin the font size to 16px for readers who never set
    // one, overriding any browser-level zoom preference.
    const saved = readFontScale();
    if (saved !== null) {
      setScale(saved);
      setDocumentFontScale(saved);
    }
  }, []);

  const updateScale = (newScale: number) => {
    setScale(applyFontScale(newScale));
  };

  const pct = Math.round(scale * 100);

  if (railMode) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center justify-center rounded-lg transition-colors hover:bg-[var(--nav-hover-bg)]"
            style={{ color: "var(--nav-fg)", paddingTop: 12, paddingBottom: 12 }}
            aria-label={`Text size ${pct}%`}
            title="Text size"
          >
            <SerifT size={T_LARGE} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="right"
          align="end"
          className="border-0 shadow-md"
          style={{ width: 208, padding: 8 }}
        >
          <FontSizeSlider
            scale={scale}
            onChange={updateScale}
            fg="var(--text)"
            track="color-mix(in srgb, var(--text-muted) 45%, transparent)"
            className="flex items-center"
          />
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return <FontSizeSlider scale={scale} onChange={updateScale} />;
}
