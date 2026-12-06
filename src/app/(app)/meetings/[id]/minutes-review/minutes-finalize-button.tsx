"use client";

/**
 * Finalize's door — drawn where "Open in Google" would be when the district
 * finishes minutes in BoardDrive (`minutesFinishIn = "app"`). Its own file so
 * the draft layouts do not load the finalized editor just to draw a button.
 *
 * It says what happens in words, sends any edit still inside its autosave
 * window (the document is built from the saved rows), and POSTs.
 */

import { useState } from "react";
import { NumberedDocIcon } from "@/components/icons/numbered-doc-icon";
import { MINUTES_STEP3_ALT_ATTR, MINUTES_STEP3_ATTR } from "./minutes-stepper";
import ConfirmDialog from "@/components/confirm-dialog";
import { CHROME_BUTTON_CLASS, CHROME_BUTTON_STYLE } from "@/lib/editor-chrome";
import type { MinutesFinalizedDoc } from "@/lib/minutes/finalized-doc";
import type { MinutesFinishIn } from "@/lib/minutes/finish-in";

/** What each draft layout needs to draw the right finish. */
export interface MinutesFinish {
  finishIn: MinutesFinishIn;
  onFinalized: (doc: MinutesFinalizedDoc) => void;
}

export function MinutesFinalizeButton({
  meetingId,
  prefix,
  onBeforeFinalize,
  onFinalized,
  hideTrigger = false,
  alternate = false,
}: {
  meetingId: string;
  prefix: string;
  /** Send edits still waiting on their autosave — the document is built from
   *  the saved rows, so anything not yet up would be left out of it. */
  onBeforeFinalize: () => Promise<unknown>;
  onFinalized: (doc: MinutesFinalizedDoc) => void;
  /** Keep the dialog but not the header button: the stepper's step 3 presses it. */
  hideTrigger?: boolean;
  /** The door that is not the district's default: reached from the stepper's menu. */
  alternate?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runFinalize = async () => {
    setError(null);
    try {
      await onBeforeFinalize();
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/minutes-finalized`, {
        method: "POST",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body?.finalized) {
        setError(body?.error || "Could not export the minutes.");
        return;
      }
      setConfirming(false);
      onFinalized(body.finalized as MinutesFinalizedDoc);
    } catch {
      setError("Could not reach the server. Check your connection and try again.");
    }
  };

  return (
    <>
      <button
        type="button"
        aria-label="Export minutes"
        {...{ [alternate ? MINUTES_STEP3_ALT_ATTR : MINUTES_STEP3_ATTR]: "" }}
        title="Export Minutes — turn the draft into one document to edit"
        className={hideTrigger ? "hidden" : CHROME_BUTTON_CLASS}
        style={hideTrigger ? undefined : CHROME_BUTTON_STYLE}
        aria-hidden={hideTrigger || undefined}
        tabIndex={hideTrigger ? -1 : undefined}
        onClick={() => {
          setError(null);
          setConfirming(true);
        }}
      >
        <NumberedDocIcon step={3} decorative className="size-6" />
      </button>

      <ConfirmDialog
        open={confirming}
        onCancel={() => setConfirming(false)}
        title="Move to step 3?"
        description={
          <>
            {/* Set like the title: the step is the question, this is its name. */}
            <span
              className="mb-3 block font-semibold tracking-tight"
              style={{ fontFamily: "var(--font-display)", fontSize: "1.375rem", color: "var(--text)" }}
            >
              Export Minutes
            </span>
            Your minutes will merge into one document.
          </>
        }
        confirmLabel="Export"
        cancelLabel="Cancel"
        confirmTone="default"
        busyLabel="Exporting…"
        onConfirm={runFinalize}
      >
        {error && (
          <div className="rounded-lg bg-danger-bg px-3 py-2 text-sm text-danger">{error}</div>
        )}
      </ConfirmDialog>
    </>
  );
}
