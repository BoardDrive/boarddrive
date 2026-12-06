"use client";

/**
 * "Add the meeting recording" — the meeting's audio or its YouTube video,
 * added only to listen to while the minutes are typed. No transcript is made
 * and nothing goes to an AI vendor (/api/meetings/[id]/recording), so this is
 * the player for districts without the Minute Maker, on every plan.
 *
 * An upload goes straight from the browser to wherever the district writes
 * files, through the same session route the Minute Maker uses
 * (`purpose: "recording"`), and is kept 90 days.
 */

import { useRef, useState } from "react";
import { FileAudio, Link2, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useAsyncAction } from "@/lib/use-async-action";
import { putFileToDriveResumableSession } from "@/lib/google/resumable-upload-client";
import { putToPresignedUrl } from "@/lib/storage/client-upload";

type Mode = "upload" | "youtube";

export default function AddRecordingDialog({
  open,
  onOpenChange,
  meetingId,
  prefix,
  replacing,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId: string;
  /** "/{slug}" or "". */
  prefix: string;
  /** A recording is already there: this one takes its place. */
  replacing: boolean;
  onAdded: () => void;
}) {
  const [mode, setMode] = useState<Mode>("upload");
  const [file, setFile] = useState<File | null>(null);
  const [link, setLink] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const save = useAsyncAction(
    async () => {
      let body: Record<string, string>;
      if (mode === "youtube") {
        body = { youtubeUrl: link.trim() };
      } else {
        if (!file) throw new Error("Choose the recording file first.");
        const mimeType = file.type || "audio/mpeg";
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/audio-upload-session`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileName: file.name, mimeType, size: file.size, purpose: "recording" }),
        });
        const session = (await res.json().catch(() => null)) as {
          target?: "drive" | "hosted";
          sessionUri?: string;
          pathname?: string;
          url?: string;
          headers?: Record<string, string>;
          error?: string;
        } | null;
        if (!res.ok) throw new Error(session?.error || "The upload could not start.");
        setProgress(0);
        const onProgress = (pct: number) => setProgress(Math.round(pct));
        if (session?.target === "hosted" && session.url && session.pathname) {
          await putToPresignedUrl(
            { pathname: session.pathname, url: session.url, headers: session.headers ?? { "Content-Type": mimeType } },
            file,
            onProgress,
          );
          body = { audioStorageKey: session.pathname, audioMimeType: mimeType };
        } else if (session?.sessionUri) {
          const driveFileId = await putFileToDriveResumableSession(session.sessionUri, file, onProgress);
          body = { audioDriveFileId: driveFileId, audioMimeType: mimeType };
        } else {
          throw new Error("The upload could not start.");
        }
      }
      const res = await fetch(`${prefix}/api/meetings/${meetingId}/recording`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const out = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(out?.error || "The recording could not be saved.");
      setFile(null);
      setLink("");
      onAdded();
      onOpenChange(false);
    },
    { fallbackMessage: "The recording could not be added." },
  );
  const busy = save.pending;
  const ready = mode === "youtube" ? link.trim().length > 0 : file !== null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (!next) {
          save.clearError();
          setProgress(null);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="flex max-w-md flex-col gap-4 p-6">
        <div className="flex flex-col gap-1.5">
          <DialogTitle>{replacing ? "Change the meeting recording" : "Add the meeting recording"}</DialogTitle>
          <DialogDescription>
            Listen to the meeting while you type the minutes. Nothing is transcribed or sent to AI.
          </DialogDescription>
        </div>

        <div className="grid grid-cols-2 gap-1 rounded-lg bg-[rgba(0,0,0,0.06)] p-1" role="tablist">
          {(
            [
              ["upload", "Upload a file", Upload],
              ["youtube", "YouTube link", Link2],
            ] as const
          ).map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={mode === value}
              disabled={busy}
              onClick={() => setMode(value)}
              className={cn(
                "inline-flex h-9 items-center justify-center gap-2 rounded-md text-sm font-medium transition-colors",
                mode === value ? "bg-card text-primary-900 shadow-sm" : "text-text-muted hover:text-text",
              )}
            >
              <Icon className="size-4" aria-hidden />
              {label}
            </button>
          ))}
        </div>

        {mode === "upload" ? (
          <div className="flex flex-col gap-2">
            <input
              ref={fileInput}
              type="file"
              accept=".mp3,.wav,.m4a,.webm,.ogg,.mp4"
              className="hidden"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                e.target.value = "";
              }}
            />
            <Button variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}>
              <FileAudio aria-hidden />
              {file ? "Choose a different file" : "Choose the recording"}
            </Button>
            {file && <p className="truncate text-sm text-text">{file.name}</p>}
            <p className="text-xs text-text-muted">
              MP3, M4A, WAV, WebM, OGG or MP4. Kept for 90 days, then deleted.
            </p>
            {progress !== null && busy && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[rgba(0,0,0,0.08)]" aria-label="Upload progress">
                <div className="h-full bg-primary-700 transition-[width]" style={{ width: `${progress}%` }} />
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <Input
              type="url"
              inputMode="url"
              placeholder="https://www.youtube.com/watch?v=…"
              value={link}
              disabled={busy}
              onChange={(e) => setLink(e.target.value)}
              aria-label="YouTube link to the meeting's video"
            />
            <p className="text-xs text-text-muted">The video plays in the editor while it is playing.</p>
          </div>
        )}

        {save.error && (
          <p className="text-sm text-danger" role="alert">
            {save.error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={busy} disabled={!ready} onClick={() => void save.run()}>
            {replacing ? "Replace" : "Add recording"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
