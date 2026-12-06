"use client";

/**
 * The header's Save — the same tile and the same cycle as the item editor's:
 * the disk, a dashed circle while it works, a green check once it is done.
 *
 * The minutes autosave, so this sends what is still inside its debounce window
 * and says so. It also follows the autosave itself (`autoStatus`), so the check
 * shows after a plain edit too, not only after a click.
 */

import { useEffect, useRef, useState } from "react";
import { CircleCheckIcon } from "@/components/ui/circle-check-icon";
import { CircleDashedIcon } from "@/components/ui/circle-dashed-icon";
import { SaveIcon, type SaveIconHandle } from "@/components/ui/save-icon";
import { CHROME_BUTTON_CLASS, CHROME_BUTTON_STYLE, CHROME_LABELED_CLASS } from "@/lib/editor-chrome";
import { ChromeLabel } from "@/components/chrome-label";
import { settleSave, type SaveOutcome } from "@/lib/save-outcome";
import { cn } from "@/lib/utils";

type Status = "idle" | "saving" | "saved" | "error";

/** Long enough to be seen when there was nothing left to send. */
const MIN_SPIN_MS = 450;
const SAVED_SHOWN_MS = 1800;

export default function MinutesSaveButton({
  onSave,
  autoStatus,
  size = "lg",
}: {
  /**
   * Send every pending edit; resolves when they are up. It failed if it throws
   * or resolves `false` — the autosave helpers catch their own errors, so
   * without the `false` this button showed "Saved" after a failed save.
   */
  onSave: () => Promise<SaveOutcome>;
  /** The worst status across the page's entries — autosave's own progress. */
  autoStatus: Status;
  /** "sm": a 32px tile, for inside a section band. "lg": the 48px header tile. */
  size?: "sm" | "lg";
}) {
  const [clicked, setClicked] = useState<Status>("idle");
  const iconRef = useRef<SaveIconHandle>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const status: Status = clicked !== "idle" ? clicked : autoStatus;
  const inFlight = status === "saving";
  const saved = status === "saved";

  const run = async () => {
    if (timer.current) clearTimeout(timer.current);
    setClicked("saving");
    const started = Date.now();
    const ok = await settleSave(onSave);
    const wait = Math.max(0, MIN_SPIN_MS - (Date.now() - started));
    timer.current = setTimeout(() => {
      setClicked(ok ? "saved" : "error");
      timer.current = setTimeout(() => setClicked("idle"), SAVED_SHOWN_MS);
    }, wait);
  };

  const iconPx = size === "sm" ? 16 : 20;
  const label = saved ? "Saved" : inFlight ? "Saving" : status === "error" ? "Save failed — try again" : "Save minutes";

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={inFlight || saved}
      className={cn(CHROME_BUTTON_CLASS, size === "sm" ? "size-8" : CHROME_LABELED_CLASS, "disabled:opacity-100")}
      style={{
        ...CHROME_BUTTON_STYLE,
        color: saved ? "var(--success, #0a6c44)" : status === "error" ? "var(--danger)" : "var(--text)",
      }}
      onClick={() => void run()}
      onMouseEnter={() => iconRef.current?.startAnimation()}
      onMouseLeave={() => iconRef.current?.stopAnimation()}
    >
      {saved ? (
        <CircleCheckIcon size={iconPx} autoPlay />
      ) : inFlight ? (
        <CircleDashedIcon size={iconPx} autoPlay />
      ) : (
        <SaveIcon ref={iconRef} size={iconPx} />
      )}
      {size !== "sm" && (
        <ChromeLabel>
          {saved ? "Saved" : inFlight ? "Saving" : status === "error" ? "Retry" : "Save"}
        </ChromeLabel>
      )}
    </button>
  );
}
