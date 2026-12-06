"use client";

import { displayModelName, formatCostUsd } from "@/lib/ai-pricing";
import { cn } from "@/lib/utils";

/**
 * What a model call cost: model, wait, price.
 *
 * Deliberately quiet and deliberately last — it is provenance, not part of the
 * decision the answer is asking the reader to make. But it is on screen rather
 * than in a log because a district weighing whether to let their office lean on
 * this should be able to see the model and the price where they are using it,
 * not have to ask us.
 *
 * The price is omitted, rather than guessed, when the configured model isn't
 * priced in `ai-pricing` — see the note there. Tokens sit in the tooltip, which
 * is where a number nobody reads out loud belongs.
 *
 * Shared by the command panel ("Do It For Me") and the policy Library so the
 * two genuinely match: the line is the same element, not two that happen to
 * agree today.
 */
export interface AiRunMetaFields {
  /** Gateway model id, e.g. "anthropic/claude-haiku-4.5". */
  model: string;
  /** Wall time of the model call, start to parsed answer. */
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Estimated list price in USD, or null when the model isn't priced here. */
  costUsd?: number | null;
}

export function AiRunMeta({
  meta,
  className,
}: {
  meta?: AiRunMetaFields | null;
  className?: string;
}) {
  if (!meta) return null;
  // A call that came back faster than a tenth of a second reads as "0.0s",
  // which looks like a missing measurement rather than a fast one.
  const seconds =
    meta.durationMs < 100 ? "<0.1s" : `${(meta.durationMs / 1000).toFixed(1)}s`;
  const tokens =
    meta.inputTokens !== undefined || meta.outputTokens !== undefined
      ? `${(meta.inputTokens ?? 0).toLocaleString()} tokens in, ${(
          meta.outputTokens ?? 0
        ).toLocaleString()} out`
      : undefined;
  return (
    <p
      title={tokens}
      className={cn(
        "flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground",
        className
      )}
    >
      <span className="font-medium">{displayModelName(meta.model)}</span>
      <span aria-hidden>·</span>
      <span>{seconds}</span>
      {typeof meta.costUsd === "number" && (
        <>
          <span aria-hidden>·</span>
          <span>about {formatCostUsd(meta.costUsd)}</span>
        </>
      )}
    </p>
  );
}
