"use client";

import { useLayoutEffect, useState } from "react";
import { Check, X, AlertCircle, Sparkles } from "lucide-react";
import { useAiReviewContext, TILE_EXPAND_MS, type AiReviewTask } from "@/lib/ai-review-context";
import type { TileColors } from "@/components/download-tiles";

const HEADER_H = 40;
const BODY_H = 28;

export function AiReviewTiles({ colors }: { colors: TileColors }) {
  const { tasks } = useAiReviewContext();
  const visible = tasks.filter((t) => t.tileEntrance !== "deferred");
  if (visible.length === 0) return null;
  return (
    <div className="space-y-1.5 mb-1.5" aria-live="polite">
      {visible.map((task) => (
        <AiReviewTile key={task.id} task={task} colors={colors} />
      ))}
    </div>
  );
}

function Spinner({ color }: { color: string }) {
  return (
    <span
      className="inline-block w-3.5 h-3.5 rounded-full shrink-0 animate-spin"
      style={{ border: `2px solid ${color}`, borderTopColor: "transparent" }}
    />
  );
}

function AiReviewTile({ task, colors }: { task: AiReviewTask; colors: TileColors }) {
  const { dismiss, completeTileEntrance, requestOpen } = useAiReviewContext();
  const entering = task.tileEntrance === "entering";
  const targetHeight = HEADER_H + BODY_H;

  const [shellW, setShellW] = useState<number | "full">(entering ? 8 : "full");
  const [shellH, setShellH] = useState(entering ? 8 : targetHeight);
  const [contentVisible, setContentVisible] = useState(!entering);
  const animating = entering && !contentVisible;

  useLayoutEffect(() => {
    if (!entering) {
      setShellW("full");
      setShellH(targetHeight);
      setContentVisible(true);
      return;
    }
    setContentVisible(false);
    setShellW(8);
    setShellH(8);
    const raf1 = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setShellW("full");
        setShellH(targetHeight);
      });
    });
    const timer = setTimeout(() => {
      setContentVisible(true);
      completeTileEntrance(task.id);
    }, TILE_EXPAND_MS);
    return () => {
      cancelAnimationFrame(raf1);
      clearTimeout(timer);
    };
  }, [entering, task.id, targetHeight, completeTileEntrance]);

  const shellStyle: React.CSSProperties = {
    width: shellW === "full" ? "100%" : shellW,
    height: animating ? shellH : "auto",
    overflow: "hidden",
    background: colors.activeBg,
    border: `1px solid ${colors.dividerColor}`,
    borderRadius: "0.75rem",
    transition: animating
      ? `width ${TILE_EXPAND_MS}ms cubic-bezier(0.22, 1, 0.36, 1), height ${TILE_EXPAND_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`
      : undefined,
    cursor: task.status === "done" ? "pointer" : "default",
  };

  const contentStyle: React.CSSProperties = {
    opacity: contentVisible ? 1 : 0,
    transition: contentVisible ? "opacity 180ms ease-out" : undefined,
  };

  function handleClick() {
    if (task.status !== "done") return;
    requestOpen(task.id);
  }

  const isDone = task.status === "done";
  const isError = task.status === "error";
  // Findings stream in during the run, so the tile can count up instead of
  // spinning silently for the whole generation.
  const found = task.data?.content.findings.length ?? 0;
  const GREEN = "#10b981";
  const RED = "#ef4444";

  return (
    <div
      className="flex flex-col justify-end"
      style={animating ? { minHeight: targetHeight } : undefined}
    >
      <div style={shellStyle} onClick={handleClick} role={isDone ? "button" : undefined} tabIndex={isDone ? 0 : undefined}
        onKeyDown={isDone ? (e) => { if (e.key === "Enter" || e.key === " ") handleClick(); } : undefined}
      >
        <div style={contentStyle}>
          {/* Header row */}
          <div className="flex items-center gap-2 px-3 py-2">
            <Sparkles className="w-3.5 h-3.5 shrink-0" strokeWidth={2} style={{ color: colors.fg }} />
            <span
              className="min-w-0 flex-1 font-semibold truncate"
              style={{ fontSize: "0.8125rem", color: colors.fgActive }}
            >
              AI Review
            </span>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); dismiss(task.id); }}
              title="Dismiss"
              className="shrink-0 rounded p-0.5 transition-opacity hover:opacity-70"
            >
              <X className="w-3.5 h-3.5" strokeWidth={2.5} style={{ color: colors.fg }} />
            </button>
          </div>

          {/* Status row */}
          <div
            style={{ height: 1, background: colors.dividerColor }}
          />
          <div className="px-3 py-2 flex items-center gap-2">
            {isError ? (
              <>
                <AlertCircle className="w-3.5 h-3.5 shrink-0" style={{ color: RED }} />
                <span className="text-xs truncate" style={{ color: RED }}>
                  {task.error ?? "Generation failed"}
                </span>
              </>
            ) : isDone ? (
              <>
                <Check className="w-3.5 h-3.5 shrink-0" style={{ color: GREEN }} />
                <span className="text-xs font-medium" style={{ color: GREEN }}>
                  Ready — click to view
                </span>
              </>
            ) : (
              <>
                <Spinner color={colors.fg} />
                {/* The count ticks up on every finding. Kept out of the
                    surrounding live region so assistive tech announces the
                    run once instead of forty times. */}
                <span className="sr-only">Analyzing meeting</span>
                <span className="text-xs" aria-hidden="true" style={{ color: colors.fg }}>
                  {found === 0
                    ? "Analyzing meeting…"
                    : `${found} finding${found === 1 ? "" : "s"} so far…`}
                </span>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
