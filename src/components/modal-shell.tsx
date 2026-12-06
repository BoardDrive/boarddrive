"use client";

import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** max-w for the card. sm = confirmations, lg = forms, xl = side-by-side review. */
type ModalSize = "sm" | "lg" | "xl";

const SIZE_CLASS: Record<ModalSize, string> = {
  sm: "max-w-sm",
  lg: "max-w-lg",
  xl: "max-w-3xl",
};

interface ModalShellProps {
  /**
   * Clicking the scrim dismisses the modal. Omit for modals that must be
   * resolved by an explicit choice.
   */
  onDismiss?: () => void;
  size?: ModalSize;
  /**
   * Full-height sheet on mobile, centered card on desktop. Use for modals with
   * enough content to need the room; confirmations look better centered.
   */
  mobileFullscreen?: boolean;
  /** Cap the card height so ModalBody scrolls instead of the page. */
  scrollable?: boolean;
  /** Heavier scrim, for media preview where the page behind should recede. */
  scrim?: "default" | "dark";
  /** Replaces the card's sizing classes outright, for non-standard dimensions. */
  cardClassName?: string;
  children: ReactNode;
}

/**
 * The overlay + card chrome shared by the app's hand-rolled modals. Callers
 * compose ModalHeader / ModalBody / ModalFooter inside it.
 *
 * New modals should generally prefer the shadcn `Dialog` primitive; this exists
 * so the pre-existing hand-rolled modals share one implementation of the shell
 * rather than 20-odd copies of the same markup.
 */
export default function ModalShell({
  onDismiss,
  size = "lg",
  mobileFullscreen = false,
  scrollable = false,
  scrim = "default",
  cardClassName,
  children,
}: ModalShellProps) {
  return (
    <div
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center",
        mobileFullscreen ? "p-0 md:p-4" : "p-4"
      )}
      style={{ background: scrim === "dark" ? "rgba(0,0,0,0.6)" : "rgba(0,0,0,0.5)" }}
      onClick={onDismiss}
    >
      <div
        className={cn(
          "overflow-hidden flex flex-col",
          cardClassName ?? [
            "w-full",
            SIZE_CLASS[size],
            mobileFullscreen
              ? "rounded-none md:rounded-2xl h-[100dvh] md:h-auto md:max-h-[calc(100vh-2rem)]"
              : "rounded-2xl",
            scrollable && !mobileFullscreen ? "max-h-[calc(100vh-2rem)]" : "",
          ]
        )}
        style={{ background: "var(--card)", boxShadow: "var(--shadow-lg)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

interface SectionProps {
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export function ModalHeader({ className, style, children }: SectionProps) {
  return (
    <div
      className={cn("px-4 py-4 md:px-6 md:py-5 flex-shrink-0", className)}
      style={{ borderBottom: "1px solid var(--border-light)", ...style }}
    >
      {children}
    </div>
  );
}

export function ModalBody({
  className,
  style,
  scroll = true,
  children,
}: SectionProps & { /** Body owns the scroll area. Off for short, fixed-height content. */ scroll?: boolean }) {
  return (
    <div
      className={cn("px-4 py-4 md:px-6 md:py-5", scroll && "overflow-y-auto flex-1 min-h-0", className)}
      style={style}
    >
      {children}
    </div>
  );
}

export function ModalFooter({ className, style, children }: SectionProps) {
  return (
    <div
      className={cn("px-4 py-4 md:px-6 md:py-4 flex-shrink-0", className)}
      style={{ borderTop: "1px solid var(--border-light)", ...style }}
    >
      {children}
    </div>
  );
}

/** The sparkle glyph the AI modals use beside their titles. */
export function ModalSparkleIcon() {
  return (
    <svg
      className="w-5 h-5 shrink-0"
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      strokeWidth="2"
      style={{ color: "var(--primary-600)" }}
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.455 2.456L21.75 6l-1.036.259a3.375 3.375 0 00-2.455 2.456z"
      />
    </svg>
  );
}

/** Shared title styling for modal headers. */
export function ModalTitle({ className, style, children }: SectionProps) {
  return (
    <h2
      className={cn("font-semibold tracking-tight", className)}
      style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "1.25rem", ...style }}
    >
      {children}
    </h2>
  );
}
