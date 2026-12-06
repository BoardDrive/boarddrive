import { cn } from "@/lib/utils";
import { HOVER_LIFT } from "@/components/ui/button";

/** Icon control in the attachment / PDF viewer toolbar — matches the summary tile. */
export const VIEWER_TOOLBAR_ICON_CLASS = cn(
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
  "border border-border bg-[var(--surface)] [box-shadow:var(--shadow-sm)]",
  "text-[var(--text-muted)] transition-[background-color,box-shadow,transform]",
  HOVER_LIFT,
  "hover:bg-black/[0.04]",
  "disabled:cursor-not-allowed disabled:opacity-35 disabled:pointer-events-none",
  "disabled:hover:bg-[var(--surface)] disabled:hover:[box-shadow:var(--shadow-sm)]",
  "active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary-700)]",
);

export const VIEWER_TOOLBAR_INPUT_CLASS = cn(
  "h-8 rounded-lg border border-border bg-[var(--surface)] text-sm text-[var(--text)]",
  "outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary-700)]/25",
);

export const VIEWER_TOOLBAR_SELECT_CLASS = cn(VIEWER_TOOLBAR_INPUT_CLASS, "px-1.5");
