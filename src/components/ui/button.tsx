import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";

/** Icon + label on meeting-tile actions (dashboard Edit/View/Print, etc.). */
export const MEETING_TILE_ICON = "size-[28px]";
export const MEETING_TILE_ICON_STROKE = 1.6;
/** Hover treatment for tiles and buttons: the Notes pager's soft drop shadow. */
export const HOVER_LIFT =
  "transition-[background-color,box-shadow] hover:[box-shadow:0_4px_16px_rgba(0,32,69,0.10),0_1px_3px_rgba(0,32,69,0.06)]";
/** Time / location / status row under the meeting title (and the typographic
 *  baseline for tile action labels — same size, weight; label color comes
 *  from the tile button variant). */
export const MEETING_TILE_DETAILS = "text-sm font-normal text-text-muted";
/** Edit, View, Print, Tools, … — same size as the location line; weight matches
 *  the nav sidebar labels. Color inherits from the tile variant. */
export const MEETING_TILE_LABEL = "text-sm font-medium";
/** Month / weekday on the date block — smaller than the tile action label.
 *  The day numeral stays on its own scale. `font-sans` locks Inter so a nearby
 *  display heading cannot leak in. */
export const MEETING_TILE_DATE_CAPTION =
  "font-sans text-[11px] font-[660] uppercase tracking-[.09em]";
/** Padded day numeral on the date block (hero, upcoming, and edit tiles). */
export const MEETING_TILE_DAY =
  "font-sans my-[3px] text-[38px] font-[680] leading-none tracking-[-0.035em] tabular-nums";
/** Meeting name on dashboard and edit tiles. Links add `hover:underline`.
 *  Same weight step as an active sidebar nav link (`font-medium`) — one
 *  notch above resting body text, not the semibold that used to overpower.
 *  One step above details (`text-sm`) so the name leads the tile. */
export const MEETING_TILE_TITLE =
  "font-sans text-lg font-medium leading-snug text-text";
/** Title, time/status, and location with the same gap between each row. */
export const MEETING_TILE_INFO = "flex min-w-0 flex-col gap-1";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors cursor-pointer outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50 data-[loading=true]:disabled:opacity-80 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        // Solid deep navy — the primary action color (replaces the old 135deg gradients)
        default: "bg-primary-900 text-white shadow-xs hover:bg-primary-800",
        // Mid navy — secondary emphasis (e.g. Edit actions)
        secondary: "bg-primary-700 text-white shadow-xs hover:bg-primary-600",
        // Light tonal — tinted primary bg with dark text (e.g. dashboard Edit tile)
        tonal: "bg-primary-200 text-primary-900 hover:bg-primary-300",
        outline: "border border-border bg-surface text-text-muted shadow-xs hover:bg-surface-warm hover:text-text",
        // Tonal fill with no border — quiet inline actions (neutral gray)
        soft: "bg-surface-low text-text-muted hover:bg-surface-warm",
        ghost: "text-text-muted hover:bg-surface-warm hover:text-text",
        destructive: "bg-danger text-white shadow-xs hover:opacity-90",
        link: "text-primary-700 underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-4 py-2",
        sm: "h-8 gap-1.5 px-3",
        lg: "h-10 px-6",
        icon: "size-9",
        // Big square action tile (icon over label), e.g. dashboard Edit/View/Print.
        // No hover lift: these sit in dense rows that get clicked at speed, and a
        // target that displaces under the cursor is a target you can miss. Depth
        // and colour change instead, so the hit area never moves.
        // A label too long for one line ("Phone Briefing") wraps onto two,
        // centred, rather than spilling out of the square.
        tile: "size-[84px] flex-col gap-2 rounded-xl px-2 whitespace-normal transition-colors duration-150 active:scale-[0.98] [&_svg]:size-[26px] [&_span]:text-sm [&_span]:font-medium [&_span]:text-center [&_span]:leading-[1.15]",
        // Touch-sized tile for the mobile action rows — same icon-over-label
        // shape so muscle memory carries across devices. 64px clears the 44px
        // minimum with room; three fit a 320px screen where three 84px do not.
        // min-h, not h: a two-line label grows the tile (and, in a grid row,
        // its neighbours) instead of overflowing 64px.
        tileSm: "min-h-16 w-full flex-col gap-1.5 rounded-xl px-1 py-1.5 whitespace-normal transition-colors duration-150 active:scale-[0.98] [&_svg]:size-[26px] [&_span]:text-sm [&_span]:font-medium [&_span]:text-center [&_span]:leading-[1.15]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  loading = false,
  children,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    /**
     * The click started work that has not finished. Shows a spinner, disables
     * the button (so a second click cannot start the work twice) and sets
     * `aria-busy`. Pair it with a `pending` flag from `useAsyncAction`, or any
     * state that is true exactly while the work runs.
     *
     * A label change ("Saving…") can ride along as the children, but is not
     * needed: the spinner is what says the click registered. The children
     * render as given, so drop your own leading icon while loading or the
     * button shows two. Has no effect with `asChild`, where the child is not
     * ours to add a spinner to.
     */
    loading?: boolean;
  }) {
  const classes = cn(buttonVariants({ variant, size, className }));

  // Slot needs exactly one child and passes it through untouched, so the
  // asChild branch must not wrap `children` in anything (a spinner sibling
  // would make it two).
  if (asChild) {
    return (
      <Slot data-slot="button" className={classes} {...props}>
        {children}
      </Slot>
    );
  }

  return (
    <button
      data-slot="button"
      data-loading={loading ? "true" : undefined}
      aria-busy={loading || undefined}
      className={classes}
      {...props}
      disabled={props.disabled || loading}
    >
      {loading && <Loader2 className="animate-spin" aria-hidden />}
      {/* An icon-only button has no room beside its glyph, so the spinner takes its place. */}
      {loading && size === "icon" ? null : children}
    </button>
  );
}

export { Button, buttonVariants };
