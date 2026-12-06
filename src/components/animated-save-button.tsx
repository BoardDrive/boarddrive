"use client";

import { useEffect, useRef, useState } from "react";
import { CircleAlert } from "lucide-react";
import { CircleCheckIcon } from "@/components/ui/circle-check-icon";
import { CircleDashedIcon } from "@/components/ui/circle-dashed-icon";
import { SaveIcon, type SaveIconHandle } from "@/components/ui/save-icon";
import { settleSave, type SaveOutcome } from "@/lib/save-outcome";
import { cn } from "@/lib/utils";

export type AnimatedSaveState = "idle" | "saving" | "saved" | "error";

/** How long a failed save keeps the button red before it settles back to Save. */
const ERROR_SHOWN_MS = 4000;

type AnimatedSaveButtonProps = {
  /**
   * Does the save. It failed if it throws or resolves to `false` (see
   * `settleSave`); anything else, including nothing, is success.
   */
  onClick: () => SaveOutcome | Promise<SaveOutcome>;
  /**
   * Controlled state. Omit to let the button own idle → saving → saved (or
   * error) from `onClick` (the settings tile confirmation Save).
   */
  state?: AnimatedSaveState;
  /**
   * Extra disable (e.g. section not dirty). Saving and saved already disable
   * the button — same as the item-editor footer Save.
   */
  disabled?: boolean;
  label?: string;
  className?: string;
};

/**
 * Primary Save control matching the item-editor footer: floppy tilts on hover,
 * dashed circle spins while saving, check draws on success. The label stays
 * "Save"; progress lives on the icon.
 */
export function AnimatedSaveButton({
  onClick,
  state: controlledState,
  disabled = false,
  label = "Save",
  className,
}: AnimatedSaveButtonProps) {
  const [internalState, setInternalState] = useState<AnimatedSaveState>("idle");
  const [flashId, setFlashId] = useState(0);
  const iconRef = useRef<SaveIconHandle>(null);
  const state = controlledState ?? internalState;
  const inFlight = state === "saving";
  const buttonDisabled = disabled || inFlight || state === "saved";

  useEffect(() => {
    if (state === "saved") setFlashId((n) => n + 1);
  }, [state]);

  const handleClick = async () => {
    if (buttonDisabled) return;
    if (controlledState === undefined) {
      setInternalState("saving");
      if (await settleSave(onClick)) {
        setInternalState("saved");
        setTimeout(() => setInternalState("idle"), 2000);
      } else {
        // Red, enabled, and says so: a failed save must not look like a saved
        // one, and a click on it is the retry.
        setInternalState("error");
        setTimeout(() => setInternalState((s) => (s === "error" ? "idle" : s)), ERROR_SHOWN_MS);
      }
      return;
    }
    await onClick();
  };

  const glyph =
    state === "saved" ? (
      <CircleCheckIcon key={flashId} size={18} autoPlay />
    ) : inFlight ? (
      <CircleDashedIcon size={18} autoPlay />
    ) : state === "error" ? (
      <CircleAlert size={18} aria-hidden />
    ) : (
      <SaveIcon ref={iconRef} size={18} />
    );
  const stateLabel =
    state === "saved" ? "Saved" : inFlight ? "Saving" : state === "error" ? "Save failed — try again" : label;

  return (
    <button
      type="button"
      onClick={() => void handleClick()}
      disabled={buttonDisabled}
      aria-label={stateLabel}
      title={stateLabel}
      className={cn(
        "inline-flex min-w-[5.5rem] shrink-0 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-[1rem] font-medium text-white transition-all duration-200 active:scale-[0.97] disabled:cursor-default disabled:active:scale-100",
        // Idle+disabled (not dirty) dims; saving/saved stay full so the spinner
        // and check stay readable — same as the item editor.
        disabled && state === "idle" ? "disabled:opacity-50" : "disabled:opacity-100",
        className
      )}
      style={{ background: state === "error" ? "var(--danger)" : "var(--primary-900)" }}
      onMouseEnter={(e) => {
        if (buttonDisabled) return;
        e.currentTarget.style.boxShadow = "inset 0 0 0 999px rgba(255,255,255,0.12)";
        iconRef.current?.startAnimation();
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.boxShadow = "";
        iconRef.current?.stopAnimation();
      }}
    >
      {glyph}
      {label}
    </button>
  );
}

/** Controlled Save for settings sections that track dirty / saving / saved. */
export function SectionSaveButton({
  dirty,
  saving,
  saved,
  failed = false,
  onClick,
  label,
}: {
  dirty: boolean;
  saving: boolean;
  saved: boolean;
  /** The last save failed. Shown until the next attempt starts. */
  failed?: boolean;
  onClick: () => void;
  label?: string;
}) {
  const state: AnimatedSaveState = saving ? "saving" : saved ? "saved" : failed ? "error" : "idle";
  return (
    <AnimatedSaveButton
      onClick={onClick}
      state={state}
      disabled={!dirty && state === "idle"}
      label={label}
    />
  );
}
