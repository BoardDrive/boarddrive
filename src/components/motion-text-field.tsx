"use client";

import { useCallback, useEffect, useRef } from "react";
import { TOOLBAR_TILE_BACKGROUND } from "@/components/tiptap-toolbar";

/**
 * The motion as moved. Default shape: its name is a tinted segment inside
 * the field's own box, on the same line as the text and divided from it —
 * one control that reads "Motion: <the motion>", rather than a label
 * stacked above a box. The border lives on the wrapper (`.motion-field` in
 * globals.css) so the label segment and the writing area share it, and it
 * highlights on focus-within exactly as the bare textarea used to on focus.
 *
 * `attached` shape: the label moves to its own header row above the field,
 * matching RichTextEditor's attached `headerLabel` branch exactly — same
 * shaded row, same bottom divider, same content padding — so a host
 * stacking Notes and Motion in one shared card (MinutesModePanel) gets two
 * fields that read as the same family rather than two different layouts.
 */
export default function MotionTextField({
  value,
  onChange,
  label = "Motion",
  placeholder = "Type the motion as moved…",
  maxHeight = "24rem",
  attached = false,
  labelStyle = "caps",
  headerBackground = TOOLBAR_TILE_BACKGROUND,
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  /**
   * "caps" (default): the small uppercase label Minutes Mode uses.
   * "plain": the item editor's field-label type (1rem, regular, sentence
   * case) — for Draft Minutes, which sets its fields like the item editor.
   */
  labelStyle?: "caps" | "plain";
  /** The attached label row's fill; see RichTextEditor's matching prop. */
  headerBackground?: string;
  placeholder?: string;
  /**
   * Grows the field with its content up to this height, then switches to an
   * internal scrollbar. Pass `"none"` to grow unbounded instead — for a host
   * (MinutesModePanel) whose OWN surface already scrolls and where a second,
   * nested scrollbar inside a long motion reads as the field being stuck
   * rather than growing. `"none"` is a real CSS value, not a sentinel: it's
   * what makes `getComputedStyle(el).maxHeight` parse to `NaN` below, which
   * is what turns the scroll cap off.
   */
  maxHeight?: string;
  /**
   * Drop the field's own border/rounding in favor of a plain top divider —
   * for a host stacking this directly under a sibling field (Notes, a vote
   * grid) inside one shared card. See RichTextEditor's matching prop.
   */
  attached?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // Grow with the content up to maxHeight, then scroll — a motion is usually
  // one or two lines, occasionally a paragraph. With maxHeight="none",
  // maxPx is NaN, needsScroll is always false, and the field just keeps
  // growing to fit whatever was typed.
  const fit = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    const maxPx = parseFloat(getComputedStyle(el).maxHeight);
    const needsScroll = Number.isFinite(maxPx) && el.scrollHeight > maxPx;
    el.style.height = needsScroll ? `${maxPx}px` : `${el.scrollHeight}px`;
    el.style.overflowY = needsScroll ? "auto" : "hidden";
  }, []);

  useEffect(() => {
    fit();
  }, [value, fit]);

  // Re-fit on every actual WIDTH change too, not just on typed input. A
  // <textarea>'s height is a plain pixel value `fit()` sets by hand — unlike
  // the Notes field (a contentEditable div, which reflows for free), it
  // never grows on its own when the SURROUNDING width changes instead of the
  // text. Dragging the Minutes Mode resize handle, collapsing the agenda
  // sidebar, or scrubbing the reader font size all rewrap the same value
  // into a different number of lines — only a fresh scrollHeight read
  // (triggered here) catches that.
  //
  // Guarded on width, not just "did a resize fire": `fit()` itself changes
  // the element's height, which is also a resize, and observing the same
  // element would otherwise re-trigger itself every time. Since `fit()`
  // never touches width, a same-width notification is always an echo of our
  // own last write — skip it — and only a genuinely new width calls `fit()`
  // again.
  const lastWidthRef = useRef<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width === undefined || width === lastWidthRef.current) return;
      lastWidthRef.current = width;
      fit();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fit]);

  if (attached) {
    // Header on its own line, field underneath — the same shape as the
    // Notes field above it (RichTextEditor's attached headerLabel branch):
    // a shaded label row with a bottom divider, then the writing area, with
    // no side-by-side split. `.motion-field-attached` supplies the top
    // divider that separates this field from whatever sits above it.
    return (
      <div className="motion-field-attached">
        <div
          className="px-3 py-2 md:py-1.5"
          style={{
            borderBottom: "1px solid var(--border-light)",
            background: headerBackground,
          }}
        >
          <span
            className={
              labelStyle === "plain"
                ? "text-[1rem] font-normal"
                : "text-xs font-semibold uppercase tracking-[0.06em]"
            }
            style={{ color: "var(--text-muted)" }}
          >
            {label}
          </span>
        </div>
        <textarea
          ref={ref}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          rows={1}
          // Same padding as the Notes field's writing area (0.75rem 1rem) and
          // the same 1rem font size, so the two fields in one card read alike.
          className="w-full resize-none px-4 py-3"
          style={{
            maxHeight,
            overflowY: "hidden",
            fontSize: "1rem",
            lineHeight: 1.5,
          }}
        />
      </div>
    );
  }

  return (
    <div className="motion-field rounded-lg overflow-hidden flex items-stretch">
      <div
        className="shrink-0 flex items-start px-3"
        style={{
          background: TOOLBAR_TILE_BACKGROUND,
          borderRight: "1px solid var(--border)",
        }}
      >
        {/* Top-aligned, and given the textarea's own top padding and line box,
            so the name sits on the motion's FIRST line however far the field
            has grown — not drifting to the middle of a long motion. */}
        <span
          className="text-xs font-semibold uppercase tracking-[0.06em]"
          style={{
            color: "var(--text-muted)",
            paddingTop: "0.75rem",
            lineHeight: "1.5rem",
          }}
        >
          {label}
        </span>
      </div>
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        rows={1}
        // Same 1rem as the Notes field (RichTextEditor's editorContent) so the
        // two fields in one card read at the same size — this used to be
        // text-sm (0.875rem), a size smaller than Notes for no reason tied to
        // the content itself.
        className="flex-1 min-w-0 resize-none px-3 py-3"
        style={{
          maxHeight,
          overflowY: "hidden",
          fontSize: "1rem",
          lineHeight: 1.5,
        }}
      />
    </div>
  );
}
