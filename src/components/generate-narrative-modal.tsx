"use client";

import { useState, useRef, useEffect } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useRole } from "@/lib/role-context";
import { usePublicConfig } from "@/lib/public-config";
import { putFileToDriveResumableSession } from "@/lib/google/resumable-upload-client";
import { putToPresignedUrl } from "@/lib/storage/client-upload";
import type { RecentVideo } from "@/lib/youtube-feed";
import { Loader2 } from "lucide-react";

interface GenerateNarrativeModalProps {
  meetingId: string;
  meetingDate?: string;
  onClose: () => void;
}

type InputType = "previous" | "audio" | "transcript" | "video";

/** The latest stored transcript for this meeting, from `?format=meta`. */
interface StoredTranscript {
  id: string;
  source: "youtube" | "audio-drive" | "audio-hosted" | "transcript";
  durationSeconds: number | null;
  createdAt: string;
}

const STORED_SOURCE_LABELS: Record<StoredTranscript["source"], string> = {
  youtube: "YouTube captions",
  "audio-drive": "audio recording",
  "audio-hosted": "audio recording",
  transcript: "uploaded transcript",
};

/** Where a recent-recording preview starts playing: past the pre-meeting dead air. */
const PREVIEW_START_SECONDS = 15 * 60;

/** How far the progress bar runs while the YouTube captions check is out. */
const CHECK_PROGRESS = 10;

/** Shape of the pre-flight answer from /api/meetings/[id]/youtube-captions. */
interface CaptionCheck {
  hasCaptions: boolean;
  languages: string[];
  durationSeconds: number | null;
  title: string | null;
  generateCredits: number | null;
}

/** "Posted 3 hours ago" for a same-day upload, else the date. */
function formatPosted(published: string): string {
  const at = Date.parse(published);
  if (!Number.isFinite(at)) return "";
  const hours = Math.floor((Date.now() - at) / 3_600_000);
  if (hours < 1) return "Posted just now";
  if (hours < 24) return `Posted ${hours} hour${hours === 1 ? "" : "s"} ago`;
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function formatVideoLength(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} hour${hours === 1 ? "" : "s"}` : `${hours}h ${rest}m`;
}

export default function GenerateNarrativeModal({
  meetingId,
  meetingDate,
  onClose,
}: GenerateNarrativeModalProps) {
  const formattedMeetingDate = meetingDate
    ? new Date(meetingDate + "T00:00:00").toLocaleDateString("en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
      })
    : null;
  const { tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const publicConfig = usePublicConfig(prefix);
  const videoRecordingLink =
    typeof publicConfig?.videoRecordingLink === "string" && publicConfig.videoRecordingLink
      ? publicConfig.videoRecordingLink
      : null;
  const [inputType, setInputType] = useState<InputType>("audio");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [transcriptFile, setTranscriptFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState(0);
  // Where the bar is right now, for the processing ease to start from — so
  // it never jumps ahead of what the requester has already seen.
  const progressRef = useRef(0);
  useEffect(() => {
    progressRef.current = progress;
  }, [progress]);
  const [processing, setProcessing] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  // Set when the pre-flight found no captions. The job is NOT submitted until
  // the requester answers the transcription offer this drives.
  const [captionPrompt, setCaptionPrompt] = useState<CaptionCheck | null>(null);
  /**
   * The channel's latest uploads, when the recordings link is a YouTube
   * channel. `null` until the YouTube tab first opens. Each one previews in
   * the dialog and can only be used from its open preview, so the secretary
   * has looked at the video — right meeting, CC offered — before it becomes
   * the URL. The list makes no captions claim of its own.
   */
  const [recentVideos, setRecentVideos] = useState<RecentVideo[] | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  /**
   * Whether this district is on segmented (four-tier) minutes.
   *
   * Resolved here rather than passed in: both callers of this modal render it
   * from state that never carried capability flags, and the only thing it
   * changes is where the success message says the minutes will arrive.
   * `null` means "not known yet".
   *
   * Cosmetic only. The route decides which pipeline runs, server-side.
   */
  const [segmentedMinutes, setSegmentedMinutes] = useState<boolean | null>(null);
  /**
   * The transcript an earlier run stored, when there is one. A re-run defaults
   * to it: the recording has not changed, and transcribing it again costs time
   * and money for the same words.
   */
  const [storedTranscript, setStoredTranscript] = useState<StoredTranscript | null>(null);
  /** Once the requester picks a source, the stored-transcript lookup landing
   *  late must not switch it out from under them. */
  const pickedSourceRef = useRef(false);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const transcriptInputRef = useRef<HTMLInputElement>(null);
  const processingRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Eases the bar toward CHECK_PROGRESS while the captions pre-flight runs. */
  const checkRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`${prefix}/api/config/public`);
        const data = (await res.json().catch(() => null)) as
          | { features?: Record<string, { enabled?: boolean } | undefined> }
          | null;
        if (!cancelled) {
          setSegmentedMinutes(!!data?.features?.minutesSegmentedEnabled?.enabled);
        }
      } catch {
        // Treat an unreachable config as "not segmented" — it only picks
        // the success message; the route decides the pipeline either way.
        if (!cancelled) setSegmentedMinutes(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [prefix]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/transcript?format=meta`);
        if (!res.ok) return; // 404: first run for this meeting
        const data = (await res.json().catch(() => null)) as { transcript?: StoredTranscript } | null;
        if (cancelled || !data?.transcript) return;
        setStoredTranscript(data.transcript);
        if (!pickedSourceRef.current) setInputType("previous");
      } catch {
        // No lookup, no option — the three upload sources still work.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [prefix, meetingId]);

  /**
   * Fetched once, the first time the YouTube tab opens. No cancel-on-cleanup:
   * with the ref guard, StrictMode's mount/unmount/mount would cancel the one
   * request and never send another, and a late answer after close is a no-op.
   */
  const recentRequestedRef = useRef(false);
  useEffect(() => {
    if (inputType !== "video" || !videoRecordingLink || recentRequestedRef.current) return;
    recentRequestedRef.current = true;
    void (async () => {
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/recent-videos`);
        const data = (await res.json().catch(() => null)) as { videos?: RecentVideo[] } | null;
        if (res.ok && Array.isArray(data?.videos)) setRecentVideos(data.videos);
      } catch {
        // No list — the recordings link below still works.
      }
    })();
  }, [inputType, videoRecordingLink, prefix, meetingId]);

  const canSubmit =
    !submitting &&
    !checking &&
    ((inputType === "previous" && storedTranscript !== null) ||
      (inputType === "video" && youtubeUrl.trim() !== "") ||
      (inputType === "audio" && audioFile !== null) ||
      (inputType === "transcript" && transcriptFile !== null));

  /**
   * Upload the recording to wherever the district writes files today — the
   * server decides (fileWritesTo), and answers with either a Drive resumable
   * session or a presigned PUT into hosted storage. Returns the form field
   * /generate-minutes reads for that destination.
   */
  const uploadAudio = async (
    file: File
  ): Promise<{ field: "audioDriveFileId" | "audioStorageKey"; value: string }> => {
    const mimeType = file.type || "audio/mpeg";
    const sessionRes = await fetch(
      `${prefix}/api/meetings/${meetingId}/audio-upload-session`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: file.name, mimeType, size: file.size }),
      }
    );
    const sessionData = (await sessionRes.json().catch(() => null)) as
      | {
          target?: "drive" | "hosted";
          sessionUri?: string;
          pathname?: string;
          url?: string;
          headers?: Record<string, string>;
          error?: string;
        }
      | null;
    if (!sessionRes.ok) {
      throw new Error(sessionData?.error || `Failed to create upload session (${sessionRes.status})`);
    }
    const onProgress = (pct: number) => setProgress(Math.round(pct * 0.8));

    if (sessionData?.target === "hosted" && sessionData.url && sessionData.pathname) {
      await putToPresignedUrl(
        {
          pathname: sessionData.pathname,
          url: sessionData.url,
          // The PUT's Content-Type is signed, so it must be the one the
          // server signed — which is the mimeType sent above.
          headers: sessionData.headers ?? { "Content-Type": mimeType },
        },
        file,
        onProgress
      );
      return { field: "audioStorageKey", value: sessionData.pathname };
    }
    if (!sessionData?.sessionUri) {
      throw new Error("Failed to create upload session");
    }
    const driveFileId = await putFileToDriveResumableSession(sessionData.sessionUri, file, onProgress);
    return { field: "audioDriveFileId", value: driveFileId };
  };

  /**
   * Ask Supadata whether the video has captions before queueing anything.
   *
   * ADVISORY, NOT A GATE. Nothing here refuses a run. A "no captions" answer
   * warns the requester and offers them the audio upload, and pressing
   * Generate again goes ahead with the video anyway.
   *
   * That is deliberate. This check was a hard gate until the field it read was
   * removed from Supadata's API, at which point it answered "no captions" for
   * every video on earth and took the YouTube input down for every district
   * (see src/ee/transcripts/supadata.ts). A third party's response shape is
   * not a good thing to stake a feature's availability on. Warning costs a
   * requester one extra click when the check is right, and costs them nothing
   * at all when it is wrong — where gating cost them the feature.
   */
  const handleSubmit = async () => {
    if (!canSubmit) return;
    setError("");

    // A warning already showing for this URL means the requester has read it
    // and pressed Generate a second time: that press IS "try anyway". Skip the
    // re-check — it would spend another credit to redraw the same warning.
    // Editing the URL clears the warning, so it can never carry to a different
    // video.
    const alreadyWarned = captionPrompt !== null;
    setCaptionPrompt(null);

    if (inputType === "video" && !alreadyWarned) {
      // The captions pre-flight is the first stretch of the same progress
      // bar, not a separate "Checking video..." step: the requester presses
      // Generate once and sees one thing happening. The bar eases toward
      // CHECK_PROGRESS while the check runs, and the submit picks up from
      // there. A "no captions" answer or an error drops the bar again.
      setChecking(true);
      setSubmitting(true);
      setProcessing(true);
      setProgress(0);
      let eased = 0;
      checkRef.current = setInterval(() => {
        eased += (CHECK_PROGRESS - eased) * 0.15;
        setProgress(Math.round(eased));
      }, 200);
      const stopChecking = (keepBar: boolean) => {
        if (checkRef.current) clearInterval(checkRef.current);
        checkRef.current = null;
        setChecking(false);
        if (!keepBar) {
          setSubmitting(false);
          setProcessing(false);
          setProgress(0);
        }
      };
      try {
        const res = await fetch(`${prefix}/api/meetings/${meetingId}/youtube-captions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: youtubeUrl }),
        });
        const data = (await res.json().catch(() => null)) as
          | { check?: CaptionCheck | null; error?: string }
          | null;
        if (!res.ok) {
          setError(data?.error || "Could not check this video. Please check the URL.");
          stopChecking(false);
          return;
        }
        if (data?.check && !data.check.hasCaptions) {
          setCaptionPrompt(data.check);
          stopChecking(false);
          return;
        }
        // A check that could not be completed (`check: null`) passes straight
        // through with no warning at all — there is nothing to warn about.
      } catch {
        // Same: a network blip on the pre-flight must not stop the job.
      }
      stopChecking(true);
      // Hand over at the bar's actual position, not CHECK_PROGRESS: a quick
      // check leaves it short of 10, and snapping up to 10 was a visible jump.
      void submitJob(Math.round(eased));
      return;
    }

    void submitJob();
  };

  /** @param startAt where the bar already is — the captions check's share. */
  const submitJob = async (startAt = 0) => {
    if (processingRef.current) clearInterval(processingRef.current);
    processingRef.current = null;
    setCaptionPrompt(null);
    setSubmitting(true);
    setProgress(startAt);
    // A YouTube link or a stored transcript has nothing to upload, so
    // "Uploading..." would describe a step that isn't happening.
    setProcessing(inputType === "video" || inputType === "previous");
    setError("");

    const formData = new FormData();
    formData.append("inputType", inputType);
    // No length on the request: it is the district's setting
    // (minutesNarrativeLength), read by the route.

    try {
      if (inputType === "video") {
        formData.append("youtubeUrl", youtubeUrl);
      } else if (inputType === "audio" && audioFile) {
        const uploaded = await uploadAudio(audioFile);
        formData.append(uploaded.field, uploaded.value);
        if (audioFile.type) formData.append("audioMimeType", audioFile.type);
      } else if (inputType === "transcript" && transcriptFile) {
        formData.append("transcriptFile", transcriptFile);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
      setSubmitting(false);
      setProgress(0);
      return;
    }

    const xhr = new XMLHttpRequest();

    // Only a transcript file is uploaded by this request: audio went to
    // storage already (its own 0–80%), and a YouTube link or a stored transcript is a
    // few bytes of form data. Mapping those few bytes' "upload" onto 0–50%
    // jumped the bar straight from the captions check's 10% to 50%.
    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable && inputType === "transcript") {
        setProgress(Math.max(startAt, Math.round((e.loaded / e.total) * 50)));
      }
    });

    // The wait for the server, eased toward 95% from wherever the bar
    // already is — never from a fixed mark ahead of it. Started once.
    const startProcessingEase = () => {
      if (processingRef.current) return;
      setProcessing(true);
      let current = Math.max(progressRef.current, startAt);
      processingRef.current = setInterval(() => {
        current += (95 - current) * 0.06;
        setProgress(Math.round(current));
        if (current >= 94.5 && processingRef.current) {
          clearInterval(processingRef.current);
          processingRef.current = null;
        }
      }, 200);
    };
    xhr.upload.addEventListener("loadend", startProcessingEase);

    xhr.addEventListener("load", () => {
      if (processingRef.current) clearInterval(processingRef.current);
      processingRef.current = null;
      setProgress(100);
      setSubmitting(false);
      setProcessing(false);

      if (xhr.status >= 200 && xhr.status < 300) {
        setSuccess(true);
      } else {
        try {
          const res = JSON.parse(xhr.responseText);
          setError(res.error || "Failed to submit. Please try again.");
        } catch {
          setError("Failed to submit. Please try again.");
        }
      }
    });

    xhr.addEventListener("error", () => {
      if (processingRef.current) clearInterval(processingRef.current);
      processingRef.current = null;
      setError("Connection error. Please try again.");
      setSubmitting(false);
      setProcessing(false);
    });

    xhr.open("POST", `${prefix}/api/meetings/${meetingId}/generate-minutes`);
    xhr.send(formData);
    // Nothing to upload for a YouTube link or a stored transcript, so don't
    // wait on the upload's end to show the wait: start it now.
    if (inputType === "video" || inputType === "previous") startProcessingEase();
  };

  const inputTypeLabels: Record<InputType, string> = {
    previous: "Previous",
    audio: "Audio",
    transcript: "Transcript",
    video: "YouTube",
  };

  return (
    /* Not closable mid-submit. Closing is what tells the page to look for
       the new run; closed before the request lands, it looked, found no new
       job yet, and never looked again — the old minutes stayed on screen as
       if they were the new ones. */
    <Dialog open={true} onOpenChange={(v) => !v && !submitting && onClose()}>
      <DialogContent className="max-w-lg p-0 max-h-[calc(100dvh-2rem)] overflow-y-auto">
        {/* Header */}
        <div className="px-6 py-5" style={{ borderBottom: "1px solid var(--border-light)" }}>
          <DialogTitle
            className="font-semibold tracking-tight"
            style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "1.5rem" }}
          >
            Generate AI Minute Maker
          </DialogTitle>
          {formattedMeetingDate && (
            <p className="mt-1 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
              {formattedMeetingDate}
            </p>
          )}
          <p className="mt-1" style={{ color: "var(--text-muted)", fontSize: "1rem" }}>
            Upload a recording or transcript to run AI Minute Maker.
          </p>
        </div>

        {success ? (
          <div className="px-6 py-10 text-center">
            <div
              className="w-16 h-16 mx-auto mb-4 rounded-full flex items-center justify-center"
              style={{ background: "var(--success-bg)" }}
            >
              <svg
                className="w-8 h-8"
                style={{ color: "var(--success)" }}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                strokeWidth="2"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h3 className="font-semibold mb-2" style={{ color: "var(--text)", fontSize: "1.125rem" }}>
              Submitted Successfully
            </h3>
            <p style={{ color: "var(--text-muted)", fontSize: "1rem" }}>
              {segmentedMinutes
                ? "Your meeting is being processed. The AI minutes will appear in the AI Minutes panel when they are ready."
                : "Your meeting is being processed. Check your email for your AI Minute Maker documents."}
            </p>
            <button
              onClick={onClose}
              className="mt-6 px-6 py-2.5 rounded-lg font-medium transition-all duration-200 hover:shadow-md"
              style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem" }}
            >
              Close
            </button>
          </div>
        ) : (
          <>
            <div className="px-6 py-5 space-y-5">
              {/* Source selector */}
              <div>
                <label className="block mb-2 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                  Source
                </label>
                <div className="flex gap-2">
                  {((storedTranscript ? ["previous", "audio", "transcript", "video"] : ["audio", "transcript", "video"]) as InputType[]).map((type) => (
                    <button
                      key={type}
                      onClick={() => {
                        pickedSourceRef.current = true;
                        setInputType(type);
                        setError("");
                        setCaptionPrompt(null);
                      }}
                      className="flex-1 px-4 py-2.5 rounded-lg font-medium transition-all duration-200"
                      style={{
                        background: inputType === type ? "var(--primary-900)" : "var(--surface)",
                        color: inputType === type ? "white" : "var(--text-muted)",
                        border: `1px solid ${inputType === type ? "var(--primary-900)" : "var(--border)"}`,
                        fontSize: "0.9375rem",
                      }}
                    >
                      {inputTypeLabels[type]}
                    </button>
                  ))}
                </div>
              </div>

              {/* One height for every source. The panels share a grid cell
                  with an invisible copy of the empty audio drop zone — the
                  tallest of the usual panels — so switching sources no
                  longer resizes the dialog. YouTube and Previous leave some
                  space under them instead; a caption warning can still grow
                  the cell, since the cell takes the taller of the two. */}
              <div className="grid">
                <div aria-hidden="true" className="invisible pointer-events-none [grid-area:1/1]">
                  <span className="block mb-2 font-medium" style={{ fontSize: "0.9375rem" }}>
                    Audio File
                  </span>
                  <div className="rounded-xl p-6 text-center" style={{ border: "2px dashed transparent" }}>
                    <div className="w-8 h-8 mx-auto mb-2" />
                    <p style={{ fontSize: "1rem" }}>Click to select an audio file</p>
                    <p className="mt-1" style={{ fontSize: "0.875rem" }}>MP3, WAV, M4A, WEBM, OGG, MP4 (up to 500 MB)</p>
                  </div>
                </div>

                {/* Previous transcript */}
                {inputType === "previous" && storedTranscript && (
                  <div
                    className="rounded-lg px-4 py-3 self-start [grid-area:1/1]"
                    style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
                  >
                    <p style={{ color: "var(--text)", fontSize: "0.9375rem", fontWeight: 500 }}>
                      Use the transcript from the last run
                    </p>
                    <p className="mt-1" style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>
                      From the {STORED_SOURCE_LABELS[storedTranscript.source] ?? "earlier run"}
                      {formatVideoLength(storedTranscript.durationSeconds)
                        ? ` (${formatVideoLength(storedTranscript.durationSeconds)})`
                        : ""}
                      , transcribed{" "}
                      {new Date(storedTranscript.createdAt).toLocaleString("en-US", {
                        month: "short",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                      . Nothing is uploaded or transcribed again.
                    </p>
                  </div>
                )}

                {/* Audio */}
                {inputType === "audio" && (
                  <div className="[grid-area:1/1]">
                    <label className="block mb-2 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                      Audio File
                    </label>
                    <div
                      onClick={() => audioInputRef.current?.click()}
                      className="rounded-xl p-6 text-center cursor-pointer transition-all duration-200"
                      style={{ border: "2px dashed var(--border)", background: "var(--surface)" }}
                    >
                      {audioFile ? (
                        <div>
                          <p style={{ color: "var(--text)", fontSize: "1rem" }}>{audioFile.name}</p>
                          <p className="mt-1" style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>
                            {(audioFile.size / (1024 * 1024)).toFixed(1)} MB
                          </p>
                        </div>
                      ) : (
                        <div>
                          <svg className="w-8 h-8 mx-auto mb-2" style={{ color: "var(--text-light)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
                          </svg>
                          <p style={{ color: "var(--text-muted)", fontSize: "1rem" }}>Click to select an audio file</p>
                          <p className="mt-1" style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>MP3, WAV, M4A, WEBM, OGG, MP4 (up to 500 MB)</p>
                        </div>
                      )}
                    </div>
                    <input ref={audioInputRef} type="file" accept=".mp3,.wav,.m4a,.webm,.ogg,.mp4" onChange={(e) => { setAudioFile(e.target.files?.[0] || null); e.target.value = ""; }} className="hidden" />
                  </div>
                )}

                {/* Transcript */}
                {inputType === "transcript" && (
                  <div className="[grid-area:1/1]">
                    <label className="block mb-2 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                      Transcript File
                    </label>
                    <div
                      onClick={() => transcriptInputRef.current?.click()}
                      className="rounded-xl p-6 text-center cursor-pointer transition-all duration-200"
                      style={{ border: "2px dashed var(--border)", background: "var(--surface)" }}
                    >
                      {transcriptFile ? (
                        <div>
                          <p style={{ color: "var(--text)", fontSize: "1rem" }}>{transcriptFile.name}</p>
                          <p className="mt-1" style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>
                            {(transcriptFile.size / 1024).toFixed(1)} KB
                          </p>
                        </div>
                      ) : (
                        <div>
                          <svg className="w-8 h-8 mx-auto mb-2" style={{ color: "var(--text-light)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
                          </svg>
                          <p style={{ color: "var(--text-muted)", fontSize: "1rem" }}>Click to select a transcript file</p>
                          <p className="mt-1" style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>VTT, SRT, or TXT</p>
                        </div>
                      )}
                    </div>
                    <input ref={transcriptInputRef} type="file" accept=".vtt,.srt,.txt" onChange={(e) => { setTranscriptFile(e.target.files?.[0] || null); e.target.value = ""; }} className="hidden" />
                  </div>
                )}

                {/* YouTube */}
                {inputType === "video" && (
                  <div className="[grid-area:1/1]">
                    <label className="block mb-2 font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                      YouTube URL
                    </label>
                    <input
                      type="url"
                      value={youtubeUrl}
                      onChange={(e) => {
                        setYoutubeUrl(e.target.value);
                        // The result belongs to the URL that was checked.
                        setCaptionPrompt(null);
                        setError("");
                      }}
                      placeholder="https://youtube.com/watch?v=..."
                      className="w-full px-4 py-2.5 rounded-lg"
                      style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
                    />
                    {recentVideos && recentVideos.length > 0 && (
                      <div className="mt-3">
                        <p className="mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
                          Recent recordings — preview one to check it&apos;s this meeting and that
                          the player shows a CC button.
                        </p>
                        <ul className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--border)" }}>
                          {recentVideos.map((video, i) => {
                            const open = previewId === video.id;
                            return (
                              <li key={video.id} style={i > 0 ? { borderTop: "1px solid var(--border-light)" } : undefined}>
                                <button
                                  type="button"
                                  onClick={() => setPreviewId(open ? null : video.id)}
                                  aria-expanded={open}
                                  className="w-full text-left px-3 py-2 transition-colors hover:bg-[var(--surface)]"
                                >
                                  <span className="block truncate font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                                    {video.title}
                                  </span>
                                  <span className="block" style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}>
                                    {formatPosted(video.published)}
                                    {open ? " · Hide preview" : " · Preview"}
                                  </span>
                                </button>
                                {open && (
                                  <div className="px-3 pb-3">
                                    <div className="relative w-full overflow-hidden rounded-md" style={{ aspectRatio: "16 / 9", background: "black" }}>
                                      {/* Starts 15 minutes in — a board recording usually opens
                                          on an empty room — playing muted, the only way a browser
                                          lets a video start by itself. It is here to show the
                                          meeting and its captions, not its sound. */}
                                      <iframe
                                        src={`https://www.youtube-nocookie.com/embed/${video.id}?start=${PREVIEW_START_SECONDS}&autoplay=1&mute=1&cc_load_policy=1&rel=0`}
                                        title={video.title}
                                        className="absolute inset-0 w-full h-full"
                                        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                                        allowFullScreen
                                      />
                                    </div>
                                    <div className="mt-2 flex flex-wrap items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setYoutubeUrl(video.url);
                                          setCaptionPrompt(null);
                                          setError("");
                                          setPreviewId(null);
                                        }}
                                        className="px-3 py-1.5 rounded-lg font-medium text-white"
                                        style={{ background: "var(--primary-900)", fontSize: "0.875rem" }}
                                      >
                                        Use this video
                                      </button>
                                      <a
                                        href={video.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="font-medium underline underline-offset-2"
                                        style={{ color: "var(--primary-700)", fontSize: "0.875rem" }}
                                      >
                                        Open on YouTube
                                      </a>
                                    </div>
                                  </div>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                    {videoRecordingLink && (
                      <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
                        <a
                          href={videoRecordingLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium underline underline-offset-2"
                          style={{ color: "var(--primary-700)" }}
                        >
                          {recentVideos && recentVideos.length > 0
                            ? "Not listed? Open your district\u2019s recordings"
                            : "Open your district\u2019s recordings"}
                        </a>
                        {" "}
                        to find this meeting&apos;s video, then paste the video URL above.
                      </p>
                    )}
                    {captionPrompt && (
                      <div
                        className="mt-3 rounded-xl p-4"
                        style={{ border: "1px solid var(--border)", background: "var(--surface)" }}
                      >
                        <p className="font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
                          We couldn&apos;t find captions on this video
                        </p>
                        <p className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                          Nothing has been submitted yet. This check is not always right — if you
                          know the video has captions, go ahead and generate.
                        </p>
                        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
                          If it really has none, YouTube publishes captions a few hours after a
                          livestream ends, so{" "}
                          {formatVideoLength(captionPrompt.durationSeconds)
                            ? `this ${formatVideoLength(captionPrompt.durationSeconds)} recording `
                            : "a recording posted today "}
                          may simply not have them yet. You can check back later, or download it
                          from YouTube Studio (Content → your video → Download) and upload it on
                          the Audio tab, which gets transcribed directly.
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            onClick={() => void submitJob()}
                            className="px-4 py-2 rounded-lg font-medium text-white transition-all duration-200 hover:shadow-md"
                            style={{ background: "var(--primary-900)", fontSize: "0.9375rem" }}
                          >
                            Generate anyway
                          </button>
                          <button
                            onClick={() => { setInputType("audio"); setCaptionPrompt(null); }}
                            className="px-4 py-2 rounded-lg font-medium transition-colors"
                            style={{ background: "var(--surface)", color: "var(--primary-900)", border: "1px solid var(--primary-900)", fontSize: "0.9375rem" }}
                          >
                            Upload the audio instead
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Progress bar */}
              {submitting && (
                <div>
                  <span className="block mb-2" style={{ color: "var(--text-muted)", fontSize: "1rem" }}>
                    {processing ? "Processing..." : "Uploading..."}
                  </span>
                  <div className="w-full rounded-lg overflow-hidden" style={{ height: "40px", background: "var(--border-light)" }}>
                    <div className="h-full rounded-lg transition-all duration-300 ease-out" style={{ width: `${progress}%`, background: "var(--accent-500)" }} />
                  </div>
                  <span className="block mt-1 tabular-nums" style={{ color: "var(--text-light)", fontSize: "0.875rem" }}>{progress}%</span>
                </div>
              )}

              {error && <p style={{ color: "var(--danger)", fontSize: "0.9375rem" }}>{error}</p>}
            </div>

            {/* Footer */}
            <div className="px-6 py-4 flex items-center justify-end gap-3" style={{ borderTop: "1px solid var(--border-light)" }}>
              <button
                onClick={onClose}
                disabled={submitting}
                className="px-5 py-2.5 rounded-lg font-medium transition-colors"
                style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
              >
                Cancel
              </button>
              <button
                onClick={handleSubmit}
                // Deliberately NOT disabled while a caption warning is showing:
                // pressing it again is how the requester says "try anyway".
                disabled={!canSubmit}
                className="px-5 py-2.5 rounded-lg font-medium text-white transition-all duration-200 hover:shadow-md disabled:opacity-50"
                style={{ background: "var(--primary-900)", fontSize: "0.875rem" }}
              >
                {submitting && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                {submitting
                    ? "Submitting..."
                    : captionPrompt
                      ? "Generate anyway"
                      : "Generate AI Minute Maker"}
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
