"use client";

import { useState } from "react";
import { ChevronDown, Lock, Pencil } from "lucide-react";
import { PublicEmbargoHeader } from "@/components/public-embargo-bar";
import { cn } from "@/lib/utils";
import {
  NOTICE_FREEZE_SUMMARY,
  type NoticeFreezeScope,
} from "@/lib/notice-freeze";

/**
 * What a published agenda still lets you change, said up front.
 *
 * The freeze is enforced in the API (`publish-freeze.ts`), and before this
 * banner the editor gave no hint of it: a secretary retyped a meeting time on
 * a posted agenda, the PUT came back 403, the client swallowed it, and the
 * change was simply gone. The controls this describes are now disabled too —
 * the banner exists so "why is that greyed out?" has an answer on the page
 * rather than in a support email.
 *
 * The two lists come from `NOTICE_FREEZE_SUMMARY`, which is the same rule the
 * API enforces, written out in sentences.
 */
export function PublishedFreezeBanner({
  scope,
  status,
  onUnpublish,
  className,
  icon,
  collapsible = false,
  countdown,
}: {
  scope: NoticeFreezeScope;
  /** PUBLISHED or ARCHIVED — both freeze, and the wording follows. */
  status: string;
  /** Superusers only: the amendment path, offered where they already are. */
  onUnpublish?: () => void;
  className?: string;
  /** Rendered left of the heading, stretched to match the two summary lines. */
  icon?: React.ReactNode;
  /** When true, only the icon + the two summary lines show until the chevron is opened. */
  collapsible?: boolean;
  /**
   * "46 hours" / "4 days" while the public-view delay holds (`usePublicEmbargo`).
   * Drawn as a dark green header joined to the top of the notice, which then
   * needs no "This meeting is published" of its own — the header says it.
   */
  countdown?: string | null;
}) {
  const { locked, editable } = NOTICE_FREEZE_SUMMARY[scope];
  const archived = status === "ARCHIVED";
  const [expanded, setExpanded] = useState(!collapsible);
  const showDetails = !collapsible || expanded;

  return (
    <div
      className={cn("mb-6 overflow-hidden rounded-xl border border-success/25", className)}
      data-tour="published-freeze"
    >
      {countdown && <PublicEmbargoHeader countdown={countdown} />}
      <div className="bg-success-bg px-4 py-3.5 md:px-5">
      <div className="flex items-stretch gap-3">
        {icon && (
          <span className="flex shrink-0 items-center text-success" aria-hidden>
            {icon}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-success" style={{ fontFamily: "var(--font-display)" }}>
            {archived
              ? "This meeting is archived — the agenda is locked."
              : countdown
                ? "The agenda is locked."
                : "This meeting is published — the agenda is locked."}
          </p>
          <p className="mt-0.5 text-sm text-success/90">
            Public agenda sections and item titles stay as posted. Supporting
            material may still be added.
          </p>
        </div>
        {collapsible && (
          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            aria-expanded={expanded}
            aria-label={expanded ? "Collapse publish details" : "Expand publish details"}
            className="flex shrink-0 items-center text-success"
          >
            <ChevronDown
              className={cn("size-5 transition-transform", expanded && "rotate-180")}
            />
          </button>
        )}
      </div>

      {showDetails && (
        // Under the heading's text, not the icon: the lock (size-8) plus the
        // row's gap-3 is 2.75rem, so nothing sits beneath it.
        <div className={icon ? "pl-11" : undefined}>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 sm:gap-x-10">
            <FreezeList icon={<Lock className="size-3.5" />} heading="Locked" entries={locked} />
            <FreezeList
              icon={<Pencil className="size-3.5" />}
              heading="Still editable"
              entries={editable}
            />
          </div>

          {!archived && (
            <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-success/90">
              {onUnpublish ? (
                <span>
                  To change the agenda itself,{" "}
                  <button
                    type="button"
                    onClick={onUnpublish}
                    className="font-semibold text-success underline underline-offset-2 hover:opacity-80"
                  >
                    unpublish it
                  </button>
                  , edit, then publish again.
                </span>
              ) : scope === "item" ? (
                <span>
                  Changing the agenda itself means unpublishing the meeting, which is
                  done from the agenda editor.
                </span>
              ) : (
                <span>
                  If the agenda itself has to change, ask a superuser to unpublish it.
                </span>
              )}
            </p>
          )}
        </div>
      )}
      </div>
    </div>
  );
}

function FreezeList({
  icon,
  heading,
  entries,
}: {
  icon: React.ReactNode;
  heading: string;
  entries: readonly string[];
}) {
  return (
    <div>
      <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[.08em] text-success">
        {icon}
        {heading}
      </p>
      <ul className="mt-1 space-y-0.5 text-sm text-success/90">
        {entries.map((entry) => (
          <li key={entry} className="flex gap-1.5">
            <span aria-hidden>&middot;</span>
            <span>{entry}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
