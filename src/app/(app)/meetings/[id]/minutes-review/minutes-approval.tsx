"use client";

/**
 * The meeting's approved copy, on the minutes page — shared by both minutes
 * paths (drafted here, or moved to Google Docs).
 *
 * No approval tracking: the only fact it shows is whether an approved-minutes
 * file is on record, which is the same thing the archive, the Print menu and
 * the public view look for. Before one exists it offers "Upload approved
 * minutes"; afterwards it names the file with Download and Replace. Either way
 * the upload is the same dialog as Tools › Upload final minutes, and it
 * replaces whatever copy was on file (approved-file.ts).
 *
 * The draft editors have no upload button; filing the approved copy is Tools ›
 * Upload final minutes. The Google Docs path uses `MinutesApprovalCard` above
 * its preview — that path also needs Download / Replace and the "Editing has
 * moved…" intro.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Download, Upload } from "lucide-react";
import MinutesModal from "@/components/minutes-modal";
import { useDownload } from "@/lib/use-download";
import { formatExportedAt } from "@/lib/minutes/google-doc-export";
import type { MinutesStatus } from "@/lib/minutes-status";

const ACTION_BUTTON_CLASS =
  "inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-lg px-4 text-center font-semibold transition-all hover:brightness-110 active:scale-[0.98]";

const SECONDARY_STYLE = {
  background: "var(--surface)",
  color: "var(--text)",
  border: "1px solid var(--border)",
} as const;

/** Superuser-only, like the page it sits on. `null` until it lands. */
function useApprovedFile(meetingId: string, prefix: string) {
  const [approved, setApproved] = useState<MinutesStatus["approved"] | null>(null);
  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/minutes-status`, {
        cache: "no-store",
      });
      const body = res.ok ? await res.json() : null;
      if (body?.status?.approved) setApproved(body.status.approved as MinutesStatus["approved"]);
    } catch {
      // Leave the last known state; the upload button works either way.
    }
  }, [meetingId, prefix]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);
  return { approved, refresh };
}

export function MinutesApprovalCard({
  meetingId,
  meetingDate,
  meetingTitle,
  prefix,
  googleButton,
  intro,
  hideUpload,
  sideButton,
  className,
}: {
  meetingId: string;
  meetingDate: string;
  meetingTitle: string;
  prefix: string;
  /** The Google Docs path's "Open in Google Docs" split button. */
  googleButton?: ReactNode;
  /** A heading above the row — the Google path's "Editing has moved…". */
  intro?: ReactNode;
  /** Leave out filing an approved copy — the finalized page offers only the document. */
  hideUpload?: boolean;
  /** A compact control drawn in a right-hand column beside `intro`, instead of
   *  the full-width row. The row below then holds only what is left. */
  sideButton?: ReactNode;
  className?: string;
}) {
  const { approved, refresh } = useApprovedFile(meetingId, prefix);
  const [uploading, setUploading] = useState(false);
  // Through the download shelf (a spinner tile, then done/failed) rather than a
  // bare link: a large or Drive-backed file can take seconds to start.
  const { download } = useDownload();
  const onFile = Boolean(approved?.fileId);
  const stamp = formatExportedAt(approved?.uploadedAt ?? "");

  return (
    <div
      className={`flex flex-col gap-3 rounded-xl border px-4 py-3 ${className ?? ""}`}
      style={{ borderColor: "var(--border)", background: "var(--card)" }}
    >
      {sideButton ? (
        <div className="flex items-center gap-4">
          <div className="min-w-0 flex-1">{intro}</div>
          <div className="flex shrink-0">{sideButton}</div>
        </div>
      ) : (
        intro
      )}
      {(onFile || !hideUpload) && (
        <p className="text-sm text-text-muted">
          {onFile ? (
            <>
              <strong style={{ color: "var(--text)" }}>Approved copy on file:</strong>{" "}
              {approved?.fileName}
              {stamp ? ` · uploaded ${stamp}` : ""}
              {approved?.uploadedByName ? ` by ${approved.uploadedByName}` : ""}
            </>
          ) : (
            <>
              When the board has approved these minutes, upload the approved copy —
              it becomes the record on the meeting.
            </>
          )}
        </p>
      )}
      {(googleButton || onFile || !hideUpload) && (
      <div className="flex w-full flex-col gap-2 sm:flex-row">
        {googleButton}
        {onFile && (
          <button
            type="button"
            className={ACTION_BUTTON_CLASS}
            style={SECONDARY_STYLE}
            onClick={() =>
              download(`${prefix}/api/meetings/${meetingId}/minutes-file/download`, {
                label: "Approved Minutes",
              })
            }
          >
            <Download className="size-4" />
            Download approved copy
          </button>
        )}
        {!hideUpload && (
          <button
            type="button"
            className={ACTION_BUTTON_CLASS}
            style={SECONDARY_STYLE}
            onClick={() => setUploading(true)}
          >
            <Upload className="size-4" />
            {onFile ? "Replace approved copy" : "Upload approved minutes"}
          </button>
        )}
      </div>
      )}

      {uploading && (
        <MinutesModal
          meetingId={meetingId}
          meetingDate={meetingDate}
          meetingTitle={meetingTitle}
          initialView="upload"
          onFiled={() => void refresh()}
          onClose={() => {
            setUploading(false);
            void refresh();
          }}
        />
      )}
    </div>
  );
}
