"use client";

/**
 * The three steps of the minutes, with the one you are on lit.
 *
 *   1 Capture   — Minutes Mode in the immersive agenda view
 *   2 Draft     — this page
 *   3 Finalize  — the one-way door to the finished document
 *
 * Step 1 is a link back to the agenda with Minutes Mode open. Step 3 does what
 * the scroll button in the header does — it clicks that button rather than
 * owning a second copy of the confirm dialog, which also keeps the Google
 * hand-over variant working. Step 2 is where you are.
 *
 * MOCKUP: drawn only by the List / Cards editors. To remove it, delete this
 * file and its use in minutes-review-client.tsx.
 */

import type { ReactNode } from "react";
import { Check, ChevronDown, Columns2PlusLeft, ScrollText } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CHROME_BUTTON_CLASS, CHROME_BUTTON_STYLE } from "@/lib/editor-chrome";
import { cn } from "@/lib/utils";

/** Both step-3 buttons in the header carry this so the stepper can press it. */
export const MINUTES_STEP3_ATTR = "data-minutes-step3";
/** The door that is not the district's default; the stepper's step-3 menu presses it. */
export const MINUTES_STEP3_ALT_ATTR = "data-minutes-step3-alt";

type Step = { n: 1 | 2 | 3; label: string };

const STEPS: Step[] = [
  { n: 1, label: "Capture Minutes" },
  { n: 2, label: "Draft Minutes" },
  { n: 3, label: "Export" },
];

/** Presses the header's hidden step-3 door, so the stepper and menus share one dialog. */
export const pressStep3 = () =>
  document.querySelector<HTMLElement>(`[${MINUTES_STEP3_ATTR}]`)?.click();

export const pressStep3Alt = () =>
  document.querySelector<HTMLElement>(`[${MINUTES_STEP3_ALT_ATTR}]`)?.click();

export default function MinutesStepper({
  current = 2,
  onCapture,
  onCaptureIntent,
  exportLabel,
  altExportLabel,
  altExportIcon,
  exportIcon,
  className,
}: {
  current?: 1 | 2 | 3;
  /** Back to the agenda with Minutes Mode open. Omitted once step 3 is under
   *  way: the finalized document has no way back to step 1, and returning to
   *  step 2 has its own control on that page — so the bar is only a marker. */
  onCapture?: () => void;
  onCaptureIntent?: () => void;
  /** Step 3's wording, per where the district finishes the minutes. */
  exportLabel?: string;
  /** The other way to finish, offered in a menu on step 3 when the page has both doors. */
  altExportLabel?: string;
  /** Drawn before the menu entry: the Google Drive icon or the BoardDrive mark. */
  altExportIcon?: ReactNode;
  /** Drawn before the default's own entry, which the menu repeats first. */
  exportIcon?: ReactNode;
  className?: string;
}) {
  return (
    <nav aria-label="Minutes steps" className={cn("flex items-center", className)} data-tour="minutes-stepper">
      <ol className="flex w-full items-center">
        {STEPS.map((step, i) => {
          const state = step.n < current ? "done" : step.n === current ? "current" : "upcoming";
          const action = step.n === 1 ? onCapture : step.n === 3 && current < 3 ? pressStep3 : undefined;
          // Drawn like the header's top-row buttons (same height, radius and
          // fill); the current step wears the pressed state the Reorder button
          // uses. A finished step swaps its scroll for a check, same words.
          const style =
            state === "current"
              ? { background: "var(--primary-200)", color: "var(--primary-900)" }
              : CHROME_BUTTON_STYLE;
          // The Tools menu's scroll, without its number: the label carries it.
          const content = (
            <>
              {/* Step 1 keeps the Tools menu's Capture icon (the agenda with
                  a notes column) even when done: it is a way back to Minutes
                  Mode, not just a box ticked. */}
              {step.n === 1 ? (
                <Columns2PlusLeft className="size-6" strokeWidth={1.75} aria-hidden />
              ) : state === "done" ? (
                <Check className="size-5" strokeWidth={2} aria-hidden />
              ) : (
                <ScrollText className="size-6" strokeWidth={1.75} aria-hidden />
              )}
              <span className={cn("truncate text-sm", state === "current" ? "font-semibold" : "font-medium")}>
                Step {step.n}: {step.n === 3 && exportLabel ? exportLabel : step.label}
              </span>
            </>
          );
          const cls = cn(CHROME_BUTTON_CLASS, "h-12 w-auto min-w-0 gap-1.5 px-3");
          return (
            <li
              key={step.n}
              className={cn("flex items-center", i < STEPS.length - 1 && "flex-1")}
              // The minutes tour's last step points here: this is the control
              // people press. The Finalize / Google buttons it presses are
              // rendered hidden.
              data-tour={step.n === 3 && action ? "minutes-step3" : undefined}
            >
              {action && step.n === 3 && altExportLabel ? (
                <div className="inline-flex items-stretch">
                  <button
                    type="button"
                    onClick={action}
                    className={cn(cls, "rounded-r-none hover:opacity-90")}
                    style={style}
                    title="Export the minutes"
                  >
                    {content}
                  </button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label="Other ways to finish the minutes"
                        className={cn(CHROME_BUTTON_CLASS, "h-12 w-9 rounded-l-none border-l hover:opacity-90")}
                        style={{ ...style, borderColor: "rgba(0,0,0,0.1)" }}
                      >
                        <ChevronDown className="size-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-60 rounded-xl border-border/50 p-1.5">
                      {/* The button's own action, repeated first: people open the
                          arrow without realising the button itself is clickable. */}
                      <DropdownMenuItem
                        onSelect={action}
                        className="gap-2.5 rounded-lg px-2 py-2.5 font-medium [&_svg]:size-5"
                      >
                        {exportIcon}
                        {exportLabel}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={pressStep3Alt}
                        className="gap-2.5 rounded-lg px-2 py-2.5 font-medium [&_svg]:size-5"
                      >
                        {altExportIcon}
                        {altExportLabel}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              ) : action ? (
                <button
                  type="button"
                  onClick={action}
                  onMouseEnter={step.n === 1 ? onCaptureIntent : undefined}
                  onFocus={step.n === 1 ? onCaptureIntent : undefined}
                  className={cn(cls, "hover:opacity-90")}
                  style={style}
                  title={step.n === 1 ? "Back to the agenda, in Minutes Mode" : "Export the minutes"}
                >
                  {content}
                </button>
              ) : (
                <div aria-current={state === "current" ? "step" : undefined} className={cls} style={style}>
                  {content}
                </div>
              )}
              {i < STEPS.length - 1 && (
                <span
                  aria-hidden
                  className={cn(
                    "mx-3 h-[1.5px] min-w-4 flex-1 rounded-full",
                    step.n < current ? "bg-primary-200" : "bg-border",
                  )}
                />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
