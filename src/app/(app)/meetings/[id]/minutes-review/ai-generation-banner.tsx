"use client";

import { AlertCircle, Bot } from "lucide-react";
import { cn } from "@/lib/utils";
import HopLoader from "@/components/hop-loader";
import { Button } from "@/components/ui/button";
import { ProBadge } from "@/components/pro-badge";
import { GENERATE_AI_BUTTON_CLASS } from "./minutes-editor-chrome";
import type { AiGenerationView } from "@/lib/ai-minutes-generation";
import { useEffect, useState } from "react";
import {
  STATUS_LINE_ROTATE_MS,
  minutesStatusLines,
  parseWritingStep,
  stepFraction,
  type MinutesInputType,
} from "@/lib/minutes-progress";

/**
 * The "no AI minutes to show" banner, shared by both minutes editors. Reads
 * on the newest AUTO_MINUTES job's state (from `useMinutesData`'s
 * `aiGenerationView`) so a run already in flight shows progress instead of
 * inviting a second one, and a run that failed says so rather than repeating
 * the generic "not available" message.
 *
 * A run in flight takes over the whole tile: no warning icon, no "AI Minutes
 * Not Available" headline. The minutes ARE on their way — they are minutes
 * out — so a warning is the wrong thing to say while the run is working. The
 * tile keeps its outer classes so the width and roughly the height are
 * unchanged and the page below does not shift.
 */
export default function AiGenerationBanner({
  aiError,
  aiErrorCode,
  aiGenerationView,
  isProEnabled,
  onGenerate,
  inColumn = false,
}: {
  aiError: string;
  aiErrorCode: string | null;
  aiGenerationView: AiGenerationView;
  isProEnabled: boolean;
  onGenerate: () => void;
  /**
   * Drawn inside a card's AI Generated Minutes column rather than across the
   * top of the page: no bottom margin, and the text stacks over a full-width
   * button because the column is half a card wide.
   */
  inColumn?: boolean;
}) {
  const failed = aiGenerationView.state === "failed";
  const inFlight = aiGenerationView.state === "generating" || aiGenerationView.state === "regenerating";

  // `feature-off` still wins over an in-flight run, exactly as it did when the
  // spinner sat in the ternary below: a district that switched AI Minute Maker
  // off gets the message, not a progress tile.
  // The hop itself now lives in HopLoader — the quality review shelves run the
  // same animation, and three inlined copies of the same three spans is how
  // the class names drift apart. The tile around it stays here: it is this
  // surface's own, sized to replace the tile below without shifting the page.
  // The caption is set like a download tile's title
  // (src/components/download-tiles.tsx, the `task.label` paragraph) — same
  // kind of thing, a named background job with a progress indicator under it,
  // so the two are meant to agree.
  if (inFlight && aiErrorCode !== "feature-off") {
    return (
      <GeneratingTile
        step={aiGenerationView.step}
        inputType={aiGenerationView.inputType as MinutesInputType | null}
        inColumn={inColumn}
      />
    );
  }

  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-xl border border-border bg-surface p-4",
        !inColumn && "mb-6 sm:flex-row sm:items-center sm:justify-between",
      )}
    >
      {/* No run yet is one line, set at `text-base` — the same size as the
          Generate button's own label beside it, so the tile reads as a
          statement and its action rather than as a warning with small print.
          A run that FAILED keeps two lines: what went wrong is worth the
          second line, and it is the one case where the detail is not
          predictable from the headline. */}
      <div className={cn("flex gap-3", failed ? "items-start" : "items-center")}>
        <AlertCircle
          className={cn(
            "shrink-0 text-text-muted",
            failed ? "mt-0.5 size-5" : "size-6",
          )}
        />
        {failed ? (
          <div>
            <p className="text-sm font-medium text-text">
              The last AI Minute Maker run did not finish
            </p>
            <p className="mt-0.5 text-sm text-text-muted">
              {aiGenerationView.message ?? aiError}
            </p>
          </div>
        ) : (
          <p className="text-base font-medium leading-tight text-text">
            No AI Minutes Generated Yet
          </p>
        )}
      </div>
      {/* A district that switched AI Minute Maker off gets no button at all:
          the live one 403s, and a Pro badge would be selling a plan they are
          already on. The message above is the whole answer, and the next
          step is Settings, not this panel. */}
      {aiErrorCode === "feature-off" ? null : isProEnabled ? (
        <Button
          data-tour="narrative-generate"
          className={cn(GENERATE_AI_BUTTON_CLASS, inColumn && "w-full")}
          onClick={onGenerate}
        >
          {/* The robot bounces only where it can be clicked — animating a
              disabled button reads as broken rather than inviting. Five
              hops then rest, so it invites without looping forever. */}
          <Bot className="size-5 animate-bounce [animation-iteration-count:5]" /> Generate AI Minutes
        </Button>
      ) : (
        <Button disabled className={cn(GENERATE_AI_BUTTON_CLASS, inColumn && "w-full")}>
          <Bot className="size-5" /> Generate AI Minutes <ProBadge />
        </Button>
      )}
    </div>
  );
}

/**
 * The in-flight tile: the hop, and under it what the run is doing now, from
 * `jobs.step` (src/lib/minutes-progress.ts).
 *
 * A phase with no counts to show may carry several lines; they appear in turn
 * and the last one stays, so a long silent call (the alignment) does not sit
 * on one sentence for a minute. A new step starts its own lines from the top.
 *
 * The bar appears only while writing, where the counts are real work done. A
 * bar parked near zero through a three-minute transcription reads as stuck,
 * and a second bar that fills during alignment and then restarts reads as
 * the run going backwards.
 */
function GeneratingTile({
  step,
  inputType,
  inColumn,
}: {
  step: string | null;
  inputType: MinutesInputType | null;
  inColumn: boolean;
}) {
  const lines = minutesStatusLines(step, inputType);
  const linesKey = lines.join("|");
  const [shown, setShown] = useState({ key: linesKey, index: 0 });
  // A new step (or a new count) restarts at its first line — derived during
  // render rather than reset in an effect.
  const index = shown.key === linesKey ? shown.index : 0;

  useEffect(() => {
    if (lines.length < 2 || index >= lines.length - 1) return;
    const timer = setTimeout(
      () => setShown({ key: linesKey, index: index + 1 }),
      STATUS_LINE_ROTATE_MS,
    );
    return () => clearTimeout(timer);
  }, [linesKey, index, lines.length]);

  const fraction = parseWritingStep(step) ? stepFraction(step) : null;
  return (
    <div className={cn("rounded-xl border border-border bg-surface p-4", !inColumn && "mb-6")}>
      <HopLoader caption="Generating AI minutes" sub={lines[index]} />
      {fraction !== null && (
        <div
          className="mx-auto mt-2 h-1 w-full max-w-xs overflow-hidden rounded-full bg-border-light"
          role="progressbar"
          aria-label="Minutes written"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fraction * 100)}
        >
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-500 ease-out"
            style={{ width: `${Math.round(fraction * 100)}%` }}
          />
        </div>
      )}
    </div>
  );
}
