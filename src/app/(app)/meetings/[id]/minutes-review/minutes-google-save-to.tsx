"use client";

/**
 * "Save to" for a minutes export to Google — the meeting's folder in the
 * district's Shared Drive, or a folder the person picks in their own Drive.
 * Shared by the one-way "Open in Google Docs" dialog and the "Copy to Google
 * Docs" dialog so both offer the same choice in the same words.
 *
 * Why the second option exists: a Doc in a Shared Drive belongs to the drive,
 * so a secretary with the Contributor role can edit it but not move it, and
 * nobody below Manager can move it out. Secretaries keep their drafts in their
 * own folders; a Doc they own, in the folder they chose, is what they can
 * actually work with.
 *
 * The folder comes from the Google Picker (`useDrivePicker`, My Drive view).
 * Under `drive.file` that pick is also what lets the server write into it. The
 * last pick is remembered per browser; the server re-checks it on every export.
 */

import { useCallback, useState } from "react";
import { Folder } from "lucide-react";
import { useDrivePicker } from "@/components/use-drive-picker";
import {
  readRememberedFolder,
  rememberFolder,
  type MinutesGoogleDocTarget,
  type MinutesGoogleDocTargetRequest,
  type MinutesGoogleDocTargets,
  type RememberedFolder,
} from "@/lib/minutes/google-doc-target";

export interface MinutesGoogleSaveTo {
  targets: MinutesGoogleDocTargets;
  target: MinutesGoogleDocTarget;
  setTarget: (t: MinutesGoogleDocTarget) => void;
  folder: RememberedFolder | null;
  /** Keys configured for the Picker: null while loading. */
  pickerConfigured: boolean | null;
  pickerReady: boolean;
  pickerOpening: boolean;
  /** The Picker is on screen — the host dialog has to stand aside. */
  pickerShowing: boolean;
  pickerError: string | null;
  openPicker: () => void;
  /** The body to POST. */
  requestBody: () => MinutesGoogleDocTargetRequest;
  /**
   * Feed the route's error code back in. Returns true when it was about the
   * folder, which has then been forgotten so the next attempt asks again.
   */
  handleErrorCode: (code: unknown) => boolean;
}

export function useMinutesGoogleSaveTo({
  targets,
  prefix,
  open,
}: {
  targets: MinutesGoogleDocTargets;
  prefix: string;
  /** Re-read the district default and the remembered folder each time the dialog opens. */
  open: boolean;
}): MinutesGoogleSaveTo {
  const preferred: MinutesGoogleDocTarget = targets.meetingFolder ? targets.preferred : "my-drive";
  const [target, setTarget] = useState<MinutesGoogleDocTarget>(preferred);
  const [folder, setFolder] = useState<RememberedFolder | null>(null);
  const [pickerShowing, setPickerShowing] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);

  // Reset on each opening, during render rather than in an effect. `open` is
  // only ever true after a click, so the localStorage read never runs on the
  // server.
  const [seenOpen, setSeenOpen] = useState(false);
  if (open !== seenOpen) {
    setSeenOpen(open);
    if (open) {
      setTarget(preferred);
      setFolder(readRememberedFolder());
      setPickerError(null);
    }
  }

  const picker = useDrivePicker({
    prefix,
    view: "my-drive",
    title: "Choose a folder for the minutes",
    fallbackHint: "leave it in My Drive and move it from Google",
    onPicked: useCallback(({ folderId, folderName }: { folderId: string; folderName: string | null }) => {
      const picked = { id: folderId, name: folderName ?? "" };
      setPickerShowing(false);
      setPickerError(null);
      setFolder(picked);
      setTarget("my-drive");
      rememberFolder(picked);
    }, []),
    onError: useCallback((message: string) => setPickerError(message), []),
    onShown: useCallback(() => setPickerShowing(true), []),
    onDismissed: useCallback(() => setPickerShowing(false), []),
  });

  const requestBody = useCallback((): MinutesGoogleDocTargetRequest => {
    if (target === "meeting-folder") return { target };
    return folder ? { target, folderId: folder.id } : { target };
  }, [target, folder]);

  const handleErrorCode = useCallback((code: unknown) => {
    if (code !== "folder-unavailable") return false;
    rememberFolder(null);
    setFolder(null);
    return true;
  }, []);

  return {
    targets,
    target,
    setTarget,
    folder,
    pickerConfigured: picker.configured,
    pickerReady: picker.ready,
    pickerOpening: picker.opening,
    pickerShowing,
    pickerError,
    openPicker: () => {
      setPickerError(null);
      void picker.open();
    },
    requestBody,
    handleErrorCode,
  };
}

const BOX_STYLE = {
  background: "var(--surface)",
  border: "1px solid var(--border)",
  color: "var(--text-muted)",
} as const;

/**
 * The chooser itself. `myDriveNote` is the host's sentence about what happens
 * to a Doc in their Drive — the one-way export shares it, a copy does not.
 */
export function MinutesGoogleSaveToField({
  saveTo,
  myDriveNote,
  disabled = false,
}: {
  saveTo: MinutesGoogleSaveTo;
  myDriveNote: string;
  disabled?: boolean;
}) {
  const { targets, target, setTarget } = saveTo;
  const both = targets.meetingFolder;

  return (
    <fieldset className="rounded-lg px-3 py-3 text-sm space-y-3 text-left" style={BOX_STYLE} disabled={disabled}>
      <legend className="sr-only">Save to</legend>
      <div className="font-medium" style={{ color: "var(--text)" }}>
        Save to
      </div>

      {both && (
        <label className="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name="minutes-google-save-to"
            className="mt-1"
            checked={target === "meeting-folder"}
            onChange={() => setTarget("meeting-folder")}
          />
          <span>
            <span className="font-medium" style={{ color: "var(--text)" }}>
              This meeting&apos;s folder
            </span>{" "}
            in the district&apos;s Google Drive. Anyone with access to that Drive can open it; moving it
            depends on your role there.
          </span>
        </label>
      )}

      <div className="flex items-start gap-2">
        {both ? (
          <input
            type="radio"
            name="minutes-google-save-to"
            className="mt-1"
            aria-label="My Google Drive"
            checked={target === "my-drive"}
            onChange={() => setTarget("my-drive")}
          />
        ) : null}
        <div className="flex-1 space-y-2">
          <div
            className={both ? "cursor-pointer" : undefined}
            onClick={both ? () => setTarget("my-drive") : undefined}
          >
            <span className="font-medium" style={{ color: "var(--text)" }}>
              A folder in my Google Drive.
            </span>{" "}
            {myDriveNote}
          </div>
          {target === "my-drive" && <FolderRow saveTo={saveTo} />}
        </div>
      </div>
    </fieldset>
  );
}

function FolderRow({ saveTo }: { saveTo: MinutesGoogleSaveTo }) {
  const { folder, pickerConfigured, pickerReady, pickerOpening, pickerError, openPicker } = saveTo;

  // No Picker keys on this deployment: there is no way to choose, so say
  // where it goes rather than offer a button that cannot work.
  if (pickerConfigured === false) {
    return <p>It will go in the top level of your Drive (My Drive). You can move it from Google.</p>;
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1"
          style={{ background: "var(--card)", border: "1px solid var(--border-light)", color: "var(--text)" }}
        >
          <Folder className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{folder ? folder.name || "Chosen folder" : "My Drive"}</span>
        </span>
        <button
          type="button"
          className="font-medium underline underline-offset-2 disabled:opacity-60"
          style={{ color: "var(--primary-700)" }}
          onClick={openPicker}
          disabled={!pickerReady || pickerOpening}
          aria-busy={pickerOpening}
        >
          {pickerOpening ? "Opening…" : folder ? "Change folder" : "Choose folder"}
        </button>
      </div>
      {pickerError && <p className="text-danger">{pickerError}</p>}
    </div>
  );
}
