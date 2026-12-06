"use client";

import { useEffect, useRef } from "react";

/**
 * Watch for the attachment summary a background workflow is still writing.
 *
 * `POST .../attachments/[id]/regenerate` rewrites the file name and
 * description inline, but hands the longer summary to a durable workflow that
 * finishes seconds to minutes after the request returns — and nulls the column
 * on its way out. So the editor has a field it knows will fill in, with no
 * event to tell it when. Without this, the only way to see the result was to
 * close the dialog and open it again later.
 *
 * There is nothing better to subscribe to: `attachmentSummaryWorkflow` writes
 * no `jobs` row, so the summary column itself is the only signal, and reading
 * it back is the whole mechanism.
 *
 * The caller owns `active` and flips it on from its own event handler — never
 * from an effect — and this hook reports back through callbacks fired from
 * timer/async callbacks rather than setting state during a render pass.
 */
const POLL_MS = 2000;
const MAX_ATTEMPTS = 45; // ~90s

export function useAttachmentSummaryPoll(opts: {
  /** The row being watched, or null when no dialog is open. */
  attachmentId: string | null;
  /** Poll while true. The caller turns this off in `onResolved` / `onGaveUp`. */
  active: boolean;
  /** Tenant path prefix, e.g. `/lhs`. */
  prefix: string;
  onResolved: (summary: string) => void;
  onGaveUp: () => void;
}) {
  // Kept fresh in an effect rather than during render, so the polling effect
  // below does not re-subscribe (and restart its backoff) every render.
  const cbRef = useRef(opts);
  useEffect(() => {
    cbRef.current = opts;
  });

  const { attachmentId, active, prefix } = opts;

  useEffect(() => {
    if (!active || !attachmentId) return;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;

    const tick = async () => {
      if (cancelled) return;
      attempts += 1;
      try {
        const res = await fetch(`${prefix}/api/attachments/${attachmentId}/summary`);
        const data = res.ok ? await res.json() : null;
        const summary: string | null = data?.aiSummary ?? null;
        if (cancelled) return;
        if (summary) {
          cbRef.current.onResolved(summary);
          return;
        }
      } catch {
        // A dropped request and "not written yet" are indistinguishable from
        // here, and both want the same thing: ask again.
      }
      if (cancelled) return;
      if (attempts >= MAX_ATTEMPTS) {
        cbRef.current.onGaveUp();
        return;
      }
      timer = setTimeout(tick, POLL_MS);
    };

    timer = setTimeout(tick, POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, attachmentId, prefix]);
}
