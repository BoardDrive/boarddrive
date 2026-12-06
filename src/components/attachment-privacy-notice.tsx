"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2, ShieldAlert } from "lucide-react";
import { createApi, type AttachmentPrivacyCheck } from "@/lib/api-client";
import { useRole } from "@/lib/role-context";

/** How often, and for how long, to ask again while the check is running. */
const POLL_MS = 1_500;
const POLL_FOR_MS = 30_000;

export interface AttachmentLocation {
  meetingId: string;
  sectionId: string;
  itemId: string;
  attachmentId: string;
}

type FlaggedLevel = "high" | "review" | "unknown";

export interface AttachmentPrivacyState {
  /** The check's answer, null until the first one arrives. */
  check: AttachmentPrivacyCheck | null;
  /** Still "pending" after POLL_FOR_MS: stop waiting, publishing will show it. */
  gaveUp: boolean;
  /** The check flagged this file: the Review Attachment dialog asks public or private. */
  flaggedLevel: FlaggedLevel | null;
  /**
   * No verdict yet: the first answer hasn't arrived, or the check is still
   * running and hasn't timed out. The dialog holds "Add" on a public file
   * until this clears, so the file can't be added before a flag shows up.
   */
  checking: boolean;
}

/**
 * The attachment privacy check's result (beta) for one just-uploaded file.
 * The check runs after the upload responds, so this asks for the result and
 * asks again while it is still running. A failed read is "no result":
 * publishing applies the same check and shows what this could not.
 */
export function useAttachmentPrivacyCheck(loc: AttachmentLocation): AttachmentPrivacyState {
  const { tenantSlug } = useRole();
  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);
  // Keyed to the file it answers: a dialog stays open while a queue of
  // uploads advances, and one file's result must never stand for the next.
  const [result, setResult] = useState<{ id: string; check: AttachmentPrivacyCheck | null; gaveUp: boolean } | null>(null);
  const { meetingId, sectionId, itemId, attachmentId } = loc;

  useEffect(() => {
    // Nothing uploaded yet (the add-item wizard renders before its first file).
    if (!attachmentId || !itemId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    const ask = async () => {
      let next: AttachmentPrivacyCheck | null = null;
      try {
        next = await api.attachments.privacyCheck(meetingId, sectionId, itemId, attachmentId);
      } catch (err) {
        console.error("[/api/.../attachments/privacy-check] failed:", err);
      }
      if (!live) return;
      const pending = !!next?.enabled && next.level === "pending";
      const stillWaiting = pending && Date.now() - startedAt < POLL_FOR_MS;
      setResult({ id: attachmentId, check: next, gaveUp: pending && !stillWaiting });
      if (stillWaiting) timer = setTimeout(ask, POLL_MS);
    };
    void ask();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [api, meetingId, sectionId, itemId, attachmentId]);

  const current = result?.id === attachmentId ? result : null;
  const check = current?.check ?? null;
  const gaveUp = current?.gaveUp ?? false;
  const level = check?.enabled ? check.level : null;
  const flaggedLevel = level === "high" || level === "review" || level === "unknown" ? level : null;
  // A failed read settles as "no result" (current set, check null), never as checking.
  const checking = !!attachmentId && !!itemId && (!current || (level === "pending" && !gaveUp));
  return { check, gaveUp, flaggedLevel, checking };
}

const HEADLINE: Record<FlaggedLevel, string> = {
  high: "This looks like a confidential record about a person",
  review: "This may be a confidential record about a person",
  unknown: "This file couldn't be checked for confidential records",
};

/** One line of what the check found, without repeating the headline. */
function reasonLine(state: AttachmentPrivacyState): string | null {
  return state.check?.reasons[0] ?? null;
}

/**
 * Inline status in the dialog body: "checking…" while the check runs, and a
 * quiet note for a flagged file that is private anyway (a private item). A
 * flagged file that could still go public is not shown here: the dialog's
 * footer becomes the choice (AttachmentPrivacyChoice). Nothing for a clean
 * file or a district without the beta — a file is never labelled "safe".
 */
export function AttachmentPrivacyStatus({
  state,
  showsChoice,
}: {
  state: AttachmentPrivacyState;
  /** The footer is asking public or private. */
  showsChoice: boolean;
}) {
  const { check, gaveUp, flaggedLevel } = state;
  if (!check?.enabled) return null;

  if (check.level === "pending") {
    return (
      <p className="flex items-center gap-2" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
        {gaveUp ? (
          "The privacy check is taking longer than usual. Its result will be shown when you publish."
        ) : (
          <>
            <Loader2 className="size-4 animate-spin shrink-0" aria-hidden />
            Checking this file for confidential records…
          </>
        )}
      </p>
    );
  }

  if (!flaggedLevel || showsChoice) return null;
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-lg px-3 py-2.5"
      style={{ background: "var(--surface)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
    >
      <ShieldAlert className="size-4 shrink-0 mt-0.5" aria-hidden style={{ color: "var(--text-muted)" }} />
      <div>
        <p className="font-medium" style={{ color: "var(--text)" }}>{HEADLINE[flaggedLevel]}</p>
        <p style={{ color: "var(--text-muted)" }}>It&rsquo;s private, so it won&rsquo;t be posted publicly.</p>
      </div>
    </div>
  );
}

/**
 * The band above a flagged file's footer buttons: what the check found and
 * that the choice is next. The dialog renders its own buttons under it
 * ("Add as public" / "Add as private") so each keeps its own button styles.
 */
export function AttachmentPrivacyChoice({ state }: { state: AttachmentPrivacyState }) {
  if (!state.flaggedLevel) return null;
  const reason = reasonLine(state);
  return (
    <div role="status" className="flex items-start gap-2.5">
      <ShieldAlert className="size-5 shrink-0 mt-0.5" aria-hidden style={{ color: "var(--danger)" }} />
      <div>
        <p className="font-semibold" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
          {HEADLINE[state.flaggedLevel]}
        </p>
        <p style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
          {reason ? `${reason}. ` : ""}Choose how to add it. Private files are seen by the board and admins only.
        </p>
      </div>
    </div>
  );
}
