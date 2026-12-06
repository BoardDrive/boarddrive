"use client";

import { DEMO_SLUG } from "@/lib/demo/constants";
import { useState, useRef, useCallback, useEffect } from "react";
import Link from "next/link";
import { Upload } from "lucide-react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useRole } from "@/lib/role-context";
import { useFeature } from "@/lib/use-feature";
import { getPublicConfig, usePublicConfig } from "@/lib/public-config";
import { INLINE_INGEST_MAX_BYTES, MAX_UPLOAD_BYTES } from "@/lib/constants";
import UploadProgressModal from "./upload-progress-modal";
import AiConsentModal, { type AttachmentConsent } from "./ai-consent-modal";
import { putFileToDriveResumableSession } from "@/lib/google/resumable-upload-client";
import { uploadHostedAttachment } from "@/lib/storage/client-upload";
import { resolveUploadMode, type UploadMode } from "@/lib/storage/upload-mode";

/**
 * Warm the upload routes while the user is still choosing a file.
 *
 * Uploads are rare enough that the processing route almost always starts cold,
 * and the cold start used to sit between "file sent" and "file named". Opening
 * the picker (or dragging a file over the drop zone) sends a GET to each route
 * the upload will hit, so the server does its setup during the seconds spent
 * in the picker and the consent dialog. See GET in /api/drive/ingest.
 *
 * Throttled per page, because dragover fires continuously and a user may open
 * and cancel the picker several times. Fire-and-forget: a failed warm-up only
 * means the upload runs as it did before.
 */
const WARM_UP_INTERVAL_MS = 60_000;
let lastWarmUpAt = 0;

function warmUploadRoutes(prefix: string, writesTo: "drive" | "hosted") {
  const now = Date.now();
  if (now - lastWarmUpAt < WARM_UP_INTERVAL_MS) return;
  lastWarmUpAt = now;
  // The processing route, plus whichever route hands out the upload URL —
  // each is its own function with its own cold start.
  const urls = [
    `${prefix}/api/drive/ingest`,
    writesTo === "drive"
      ? `${prefix}/api/drive/upload-session`
      : `${prefix}/api/storage/upload-token`,
  ];
  for (const url of urls) {
    fetch(url, { cache: "no-store" }).catch(() => {});
  }
}

/** Where a file's bytes landed: a Drive file id or a hosted-storage key. */
type PlacedBytes = { driveFileId?: string; storageKey?: string };

/**
 * An upload started before the file joined the queue — while the consent
 * dialog is open. `progress` is kept so the queue can pick up where it got to;
 * `onProgress` is attached once the queue is showing it.
 */
type PreUpload = {
  promise: Promise<PlacedBytes>;
  progress: number;
  onProgress?: (pct: number) => void;
};

interface FileUploadProps {
  meetingId: string;
  sectionId: string;
  itemId: string;
  /** Closed-session state of the parent, used to default and lock AI consent. */
  sectionIsPrivate?: boolean;
  itemIsPrivate?: boolean;
  /**
   * Default the "Private attachment" checkbox. Description-toolbar uploads
   * pass false (public field → public file); Private note-toolbar uploads
   * pass true. Omit to keep the fail-safe private default used by the
   * standalone upload card.
   */
  defaultPrivate?: boolean;
  onUploadComplete: (
    attachment: {
      id: string;
      fileName: string;
      description?: string;
      mimeType: string;
      fileSize: number;
      driveFileId: string | null;
      storageKey?: string | null;
      storageProvider?: string | null;
      url?: string;
      piiCounts?: Record<string, number>;
      nonExtractable?: boolean;
      isPrivate?: boolean;
      aiConsent?: boolean;
    },
    originalFileName: string,
    /** The picked file, so a host can preview it without fetching it back. */
    file?: File
  ) => void;
  /**
   * The host shows its own review dialog from the moment files are picked —
   * preview drawn from the local file, progress inside it — instead of this
   * component's progress modal, which is then not shown. `onQueued` fires once
   * the files are committed to upload (after the AI-consent question),
   * `onProgress` as each one moves (0–100), and `onFailed` when one will not
   * reach `onUploadComplete` this time: an error (shown under the button as
   * usual) or the unreadable-file prompt, whose "upload anyway" completes it
   * later.
   */
  reviewWhileProcessing?: {
    /** `aiDescribes`: the files go to the AI for a name and description. */
    onQueued(files: File[], aiDescribes: boolean): void;
    onProgress(file: File, progress: number): void;
    onFailed(file: File): void;
  };
  disabled?: boolean;
  /** Short horizontal tile on mobile (item editor upload grid) */
  compact?: boolean;
  /**
   * "tile" (default) is the dashed drop-zone card used by the wizard and item
   * editor's upload grid. "row" is a single menu-item line — icon + label,
   * no subtitle, no drag-and-drop affordance — for hosts that list all four
   * upload methods as options rather than dedicating a grid cell to each.
   * "icon" is a single square icon button with no label at all, for a host
   * that packs all four methods into one small always-visible toolbar (the
   * add-item composer's inline Attachments toolbar).
   */
  variant?: "tile" | "row" | "icon" | "button";
  /**
   * Stretch the "button" variant to fill its container. Off by default so a
   * host laying several of these out in a flex row (the wizard) keeps them
   * sized to their own label; the item editor's 2x2 grid turns this on so
   * all four buttons read as one row of equal cells rather than shrink-wrapped
   * text next to two that happen to fill their grid cell already.
   */
  fullWidth?: boolean;
  /** Upload progress / consent / confirmation overlays — parent keeps sibling UI visible. */
  onOverlayOpenChange?: (open: boolean) => void;
  /** Override the icon-variant button classes (e.g. composer toolbar radius). */
  iconTriggerClassName?: string;
  /**
   * Server-resolved config — the same answers `/api/config/public` would
   * give for these fields. When all three of `fileWritesTo`,
   * `hostedStorageConfigured` and `googleDriveConfigured` are provided, this
   * component skips waiting on `usePublicConfig`'s client fetch and renders
   * on first paint instead of appearing once that request resolves. Omit to
   * keep the client-fetched default (used by hosts, like the composer/wizard
   * modals, that don't have this precomputed server-side).
   */
  tenantId?: string | null;
  fileWritesTo?: "hosted" | "drive";
  hostedStorageConfigured?: boolean;
  googleDriveConfigured?: boolean;
  /** Server-resolved `driveUploadsEnabled` capability state — same reasoning as above. */
  driveUploadsEnabled?: boolean;
}

const ROW_TRIGGER_CLASS =
  "w-full flex items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-transparent";
const ROW_ICON_CLASS = "w-4 h-4 shrink-0 text-muted-foreground";
const ICON_TRIGGER_CLASS =
  "shrink-0 px-2 py-1 rounded transition-colors hover:bg-black/5 disabled:opacity-40 disabled:cursor-not-allowed";
/**
 * A resting outline with a one-word label, sized to match the other secondary
 * buttons on the item editor (Review writing / Move / Copy). Replaces the
 * aspect-square dropzone tiles, which cost four rows of height to say what a
 * word says.
 */
export const BUTTON_TRIGGER_CLASS =
  "inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-card px-3 text-sm font-medium text-muted-foreground transition-all hover:bg-muted hover:text-foreground active:scale-[0.97] disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-card disabled:active:scale-100";

interface QueueItem {
  file: File;
  status: "pending" | "uploading" | "needs-confirmation" | "done" | "error";
  progress: number;
  error?: string;
  confirmNonExtractable?: boolean;
  /** Captured before upload — see AiConsentModal. */
  consent?: AttachmentConsent;
  /** Set once the bytes are in Drive or hosted storage — the confirm retry
   *  re-ingests this id/key instead of uploading the file a second time. */
  driveFileId?: string;
  storageKey?: string;
}

function FileUploadHostedUnavailableCard({ compact, variant = "tile", fullWidth = false }: { compact?: boolean; variant?: "tile" | "row" | "icon" | "button"; fullWidth?: boolean }) {
  if (variant === "icon") {
    return (
      <button type="button" disabled title="Upload a file — storage unavailable" className={ICON_TRIGGER_CLASS}>
        <svg className="w-4 h-4 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
        </svg>
      </button>
    );
  }
  if (variant === "row") {
    return (
      <div className={ROW_TRIGGER_CLASS}>
        <svg className={ROW_ICON_CLASS} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
        </svg>
        <span className="flex-1">Upload a file</span>
        <span className="text-xs font-medium shrink-0" style={{ color: "var(--warning)" }}>
          Unavailable
        </span>
      </div>
    );
  }
  if (variant === "button") {
    return (
      <button type="button" disabled title="Upload a file — storage unavailable" className={fullWidth ? `${BUTTON_TRIGGER_CLASS} w-full` : BUTTON_TRIGGER_CLASS}>
        <Upload className={ROW_ICON_CLASS} strokeWidth={1.75} />
        Upload
      </button>
    );
  }
  return (
    <div className="relative h-full">
      <div
        className={compact
          ? "h-full rounded-xl max-md:px-3 max-md:py-2 max-md:flex max-md:flex-row max-md:items-center max-md:justify-center max-md:gap-2 p-6 text-center flex flex-col items-center justify-center"
          : "h-full rounded-xl p-6 text-center flex flex-col items-center justify-center"}
        style={{
          border: "2px dashed var(--border)",
          background: "var(--surface)",
          opacity: 0.55,
        }}
      >
        <p style={{ color: "var(--text-muted)", fontSize: compact ? "0.8125rem" : "1rem" }}>
          File storage is not available on this server
        </p>
        <p style={{ color: "var(--text-light)", fontSize: "0.875rem" }} className={compact ? "hidden md:block mt-1" : "mt-1"}>
          Hosted uploads need a linked private Blob store. This is not a Google Drive setup step.
        </p>
      </div>
    </div>
  );
}

function FileUploadDriveNotConfiguredCard({ compact, canConfigure, prefix, variant = "tile", fullWidth = false }: { compact?: boolean; canConfigure: boolean; prefix: string; variant?: "tile" | "row" | "icon" | "button"; fullWidth?: boolean }) {
  if (variant === "icon") {
    return (
      <button type="button" disabled title="Upload a file — setup needed" className={ICON_TRIGGER_CLASS}>
        <svg className="w-4 h-4 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
        </svg>
      </button>
    );
  }
  if (variant === "row") {
    return (
      <div className={ROW_TRIGGER_CLASS}>
        <svg className={ROW_ICON_CLASS} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
        </svg>
        <span className="flex-1">Upload a file</span>
        <span className="text-xs font-medium shrink-0" style={{ color: "var(--warning)" }}>
          {canConfigure ? <Link href={`${prefix}/admin/settings/google`}>Setup needed</Link> : "Setup needed"}
        </span>
      </div>
    );
  }
  if (variant === "button") {
    return (
      <button type="button" disabled title="Upload a file — setup needed" className={fullWidth ? `${BUTTON_TRIGGER_CLASS} w-full` : BUTTON_TRIGGER_CLASS}>
        <Upload className={ROW_ICON_CLASS} strokeWidth={1.75} />
        Upload
      </button>
    );
  }
  return (
    <div className="relative h-full">
      <div
        className={compact
          ? "h-full rounded-xl max-md:px-3 max-md:py-2 max-md:flex max-md:flex-row max-md:items-center max-md:justify-center max-md:gap-2 p-6 text-center flex flex-col items-center justify-center"
          : "h-full rounded-xl p-6 text-center flex flex-col items-center justify-center"}
        style={{
          border: "2px dashed var(--border)",
          background: "var(--surface)",
          opacity: 0.55,
        }}
      >
        <svg className={compact ? "w-5 h-5 shrink-0 max-md:mx-0 md:w-8 md:h-8 md:mx-auto md:mb-2" : "w-8 h-8 mx-auto mb-2"} style={{ color: "var(--text-light)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
        </svg>
        <p style={{ color: "var(--text-muted)", fontSize: compact ? "0.8125rem" : "1rem" }} className={compact ? "max-md:truncate max-md:m-0" : undefined}>
          {compact ? <span className="max-md:inline md:hidden">Upload file</span> : null}
          {compact ? <span className="hidden md:inline">Drop files here or click to upload</span> : "Drop files here or click to upload"}
        </p>
        <p style={{ color: "var(--text-light)", fontSize: "0.875rem" }} className={compact ? "hidden md:block mt-1" : "mt-1"}>PDF, Word, Excel, PowerPoint, Images</p>
      </div>
      <div
        className="absolute top-2 right-2 px-2 py-0.5 rounded-full font-medium text-center pointer-events-auto"
        style={{ background: "var(--warning-bg)", color: "var(--warning)", fontSize: "0.6875rem" }}
      >
        {canConfigure ? (
          <Link href={`${prefix}/admin/settings/google`}>Setup needed</Link>
        ) : (
          "Setup needed"
        )}
      </div>
    </div>
  );
}


export default function FileUpload(props: FileUploadProps) {
  const { tenantSlug, role } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  // Shared deduped reader rather than a bare fetch: a host that already warmed
  // this cache (the add-item composer does, on mount) resolves the mode during
  // the first render, so opening its Attachments pill shows no pause. Hosts
  // that resolved these fields server-side (the item editor) skip this
  // entirely via the props below, so the button renders on first paint.
  const publicConfig = usePublicConfig(prefix);
  const uploadsFeature = useFeature(prefix, "driveUploadsEnabled");
  const uploadsEnabled = props.driveUploadsEnabled ?? uploadsFeature.enabled;

  const hasServerConfig =
    props.fileWritesTo !== undefined &&
    props.hostedStorageConfigured !== undefined &&
    props.googleDriveConfigured !== undefined;

  const tenantId =
    props.tenantId !== undefined
      ? props.tenantId
      : typeof publicConfig?.tenantId === "string" ? publicConfig.tenantId : null;
  // null means still loading OR anonymous; either way there is nothing to
  // render yet. An authenticated read that fails resolves to blocked-hosted
  // through resolveUploadMode's own fail-toward-hosted rule.
  const mode: UploadMode | undefined = hasServerConfig
    ? resolveUploadMode({
        fileWritesTo: props.fileWritesTo!,
        hostedStorageConfigured: props.hostedStorageConfigured!,
        googleDriveConfigured: props.googleDriveConfigured!,
      })
    : publicConfig
      ? resolveUploadMode({
          fileWritesTo: publicConfig.fileWritesTo,
          hostedStorageConfigured: publicConfig.hostedStorageConfigured === true,
          googleDriveConfigured: publicConfig.googleDriveConfigured === true,
        })
      : undefined;

  // District switched uploads off — render nothing rather than a button that 403s.
  if (!uploadsEnabled) return null;
  if (mode === undefined) return null;
  if (mode === "blocked-hosted") {
    return <FileUploadHostedUnavailableCard compact={props.compact} variant={props.variant} fullWidth={props.fullWidth} />;
  }
  if (mode === "blocked-drive") {
    const canConfigure = role === "SUPERUSER" || role === "PLATFORM_ADMIN";
    return <FileUploadDriveNotConfiguredCard compact={props.compact} canConfigure={canConfigure} prefix={prefix} variant={props.variant} fullWidth={props.fullWidth} />;
  }
  return <FileUploadInner {...props} writesTo={mode} tenantId={tenantId} />;
}

function FileUploadInner({
  meetingId,
  sectionId,
  itemId,
  onUploadComplete,
  disabled,
  compact,
  variant = "tile",
  fullWidth = false,
  sectionIsPrivate,
  itemIsPrivate,
  defaultPrivate,
  writesTo,
  tenantId,
  onOverlayOpenChange,
  iconTriggerClassName,
  reviewWhileProcessing,
}: FileUploadProps & { writesTo: "drive" | "hosted"; tenantId: string | null }) {
  const { tenantSlug, role } = useRole();
  // Read through a ref: processQueue is a long-lived callback, and the host
  // passes a fresh object each render.
  const reviewRef = useRef(reviewWhileProcessing);
  useEffect(() => {
    reviewRef.current = reviewWhileProcessing;
  });
  const isDemo = tenantSlug === DEMO_SLUG;
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [pendingConfirmation, setPendingConfirmation] = useState<File | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadingRef = useRef(false);

  const uploading = queue.some((q) => q.status === "uploading" || q.status === "pending");
  const inactive = disabled || uploading || isDemo;
  const warmUp = useCallback(() => {
    if (!isDemo) warmUploadRoutes(prefix, writesTo);
  }, [isDemo, prefix, writesTo]);
  const openPicker = () => {
    if (inactive) return;
    warmUp();
    inputRef.current?.click();
  };

  /**
   * Send one file's bytes to wherever this district's files are written, and
   * report where they landed. Throws with a user-facing message on failure.
   */
  const uploadBytes = useCallback(
    async (file: File, onProgress: (pct: number) => void): Promise<PlacedBytes> => {
      if (writesTo === "hosted") {
        if (!tenantId) throw new Error("Hosted file storage is not available.");
        const uploaded = await uploadHostedAttachment({
          file,
          meetingId,
          sectionId,
          itemId,
          handleUploadUrl: `${prefix}/api/storage/upload-token`,
          onProgress,
        });
        return { storageKey: uploaded.pathname };
      }
      const sessionRes = await fetch(`${prefix}/api/drive/upload-session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          fileSize: file.size,
          meetingId,
          sectionId,
          itemId,
        }),
      });
      if (!sessionRes.ok) {
        const data = await sessionRes.json().catch(() => null);
        throw new Error(data?.error || "Upload failed");
      }
      const sessionData = (await sessionRes.json().catch(() => null)) as {
        sessionUri?: string;
      } | null;
      if (!sessionData?.sessionUri) throw new Error("Upload failed");
      // PUT to Google directly with real progress — the byte transfer
      // dominates for large files.
      const driveFileId = await putFileToDriveResumableSession(
        sessionData.sessionUri,
        file,
        onProgress
      );
      return { driveFileId };
    },
    [writesTo, tenantId, meetingId, sectionId, itemId, prefix]
  );

  /** Remove bytes that were uploaded but will never become an attachment. */
  const deletePlaced = useCallback(
    (placed: PlacedBytes) => {
      // Best-effort: a failed delete just leaves a file in the draft folder
      // (or, for hosted storage, one the orphan sweep removes within a day).
      const ref = placed.storageKey
        ? { storageKey: placed.storageKey }
        : placed.driveFileId
          ? { driveFileId: placed.driveFileId }
          : null;
      if (!ref) return;
      fetch(`${prefix}/api/drive/ingest`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...ref, meetingId, sectionId, itemId }),
        keepalive: true,
      }).catch(() => {});
    },
    [prefix, meetingId, sectionId, itemId]
  );

  // Uploads started while the consent dialog is open. The dialog decides what
  // AI may read and whether the attachment is private — neither of which is a
  // question about storing the bytes, which happens either way — so the upload
  // need not wait for the answer. Keyed by File; taken by processQueue.
  const preUploads = useRef(new Map<File, PreUpload>());

  const preUpload = useCallback(
    (files: File[]) => {
      // The demo answers every storage route with a signup prompt, which must
      // not appear over the consent dialog.
      if (tenantSlug === "demo") return;
      for (const file of files) {
        // Oversize files fail in processQueue with the usual message.
        if (file.size > MAX_UPLOAD_BYTES || preUploads.current.has(file)) continue;
        const entry: PreUpload = { progress: 0, promise: Promise.resolve({}) };
        entry.promise = uploadBytes(file, (pct) => {
          entry.progress = pct;
          entry.onProgress?.(pct);
        });
        // A failure surfaces when processQueue awaits it; until then it must
        // not reach the console as an unhandled rejection.
        entry.promise.catch(() => {});
        preUploads.current.set(file, entry);
      }
    },
    [tenantSlug, uploadBytes]
  );

  /** The user cancelled the consent dialog: delete whatever already went up. */
  const discardPreUploads = useCallback(
    (files: File[]) => {
      for (const file of files) {
        const entry = preUploads.current.get(file);
        if (!entry) continue;
        preUploads.current.delete(file);
        entry.promise.then(deletePlaced, () => {});
      }
    },
    [deletePlaced]
  );

  /**
   * Send the next waiting file's bytes while the current one is being
   * processed. Processing (reading the file, the AI name) is server time the
   * connection otherwise sits idle for, so with several files each upload
   * overlaps the previous file's processing instead of queueing behind it.
   * One file ahead at a time: each finished upload starts the one after it.
   */
  const uploadAhead = useCallback(
    (items: QueueItem[], after: number) => {
      const startNext = (from: number) => {
        for (let i = from + 1; i < items.length; i++) {
          const q = items[i];
          if (q.status !== "pending" || q.driveFileId || q.storageKey) continue;
          preUpload([q.file]);
          const entry = preUploads.current.get(q.file);
          // No entry: an oversize file, which fails when its turn comes.
          if (!entry) continue;
          const onward = () => startNext(i);
          entry.promise.then(onward, onward);
          return;
        }
      };
      startNext(after);
    },
    [preUpload]
  );

  const processQueue = useCallback(
    async (items: QueueItem[]) => {
      if (uploadingRef.current) return;
      uploadingRef.current = true;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.status !== "pending") continue;

        // Snapshot the confirmation flag at iteration time. The closure captures
        // it so a later state update doesn't change what's sent for this file.
        const confirmNonExtractable = item.confirmNonExtractable === true;
        const mimeType = item.file.type || "application/octet-stream";

        const fail = (message: string) => {
          setQueue((prev) =>
            prev.map((q) =>
              q.file === item.file ? { ...q, status: "error" as const, error: message } : q
            )
          );
          reviewRef.current?.onFailed(item.file);
        };

        // The server enforces this too, but failing here avoids uploading the
        // whole file just to have it rejected.
        if (item.file.size > MAX_UPLOAD_BYTES) {
          fail(`File exceeds the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`);
          continue;
        }

        // Mark as uploading
        setQueue((prev) =>
          prev.map((q) => (q.file === item.file ? { ...q, status: "uploading" as const } : q))
        );

        try {
          let driveFileId = item.driveFileId;
          let storageKey = item.storageKey;

          if (!driveFileId && !storageKey) {
            // Started while the consent dialog was open, if it was shown — see
            // preUpload. Otherwise the bytes go now.
            const pre = preUploads.current.get(item.file);
            preUploads.current.delete(item.file);
            const setProgress = (mapped: number) =>
              setQueue((prev) =>
                prev.map((q) => (q.file === item.file ? { ...q, progress: mapped } : q))
              );
            let placed: PlacedBytes;
            if (pre) {
              setProgress(Math.round(pre.progress * 0.7));
              pre.onProgress = (pct) => setProgress(Math.round(pct * 0.7));
              placed = await pre.promise;
            } else {
              placed = await uploadBytes(item.file, (pct) => setProgress(Math.round(pct * 0.7)));
            }
            driveFileId = placed.driveFileId;
            storageKey = placed.storageKey;
            setQueue((prev) =>
              prev.map((q) => (q.file === item.file ? { ...q, driveFileId, storageKey } : q))
            );
          }

          // This file's bytes are placed; start on the next file's.
          uploadAhead(items, i);

          // Ingest: the server reads the file back (from Drive, from hosted
          // storage, or from the inline copy below), runs AI, and creates the
          // attachment row. Animate 70 → ~95 while it works.
          setQueue((prev) =>
            prev.map((q) => (q.file === item.file ? { ...q, progress: 70 } : q))
          );
          let current = 70;
          const interval = setInterval(() => {
            current += (95 - current) * 0.06;
            setQueue((prev) =>
              prev.map((q) =>
                q.file === item.file ? { ...q, progress: Math.round(current) } : q
              )
            );
            if (current >= 94.5) clearInterval(interval);
          }, 200);

          const meta = JSON.stringify({
            ...(storageKey ? { storageKey } : { driveFileId }),
            fileName: item.file.name,
            mimeType,
            meetingId,
            sectionId,
            itemId,
            ...(confirmNonExtractable ? { confirmNonExtractable: true } : {}),
            aiConsent: item.consent?.aiConsent === true,
            isPrivate: item.consent?.isPrivate === true,
            ...(item.consent?.declinedDescription
              ? { declinedDescription: item.consent.declinedDescription }
              : {}),
          });
          // A small Drive file also travels inline, so the server can skip
          // downloading it back from Google. The server checks it against
          // Drive's checksum and downloads anyway on any mismatch. Hosted
          // files are read back from same-region storage, where there is
          // little to save.
          let ingestBody: BodyInit = meta;
          const ingestHeaders: Record<string, string> = {};
          if (driveFileId && item.file.size <= INLINE_INGEST_MAX_BYTES) {
            const form = new FormData();
            form.append("meta", meta);
            form.append("file", item.file);
            ingestBody = form;
          } else {
            ingestHeaders["Content-Type"] = "application/json";
          }

          let ingestRes: Response;
          try {
            ingestRes = await fetch(`${prefix}/api/drive/ingest`, {
              method: "POST",
              headers: ingestHeaders,
              body: ingestBody,
            });
          } finally {
            clearInterval(interval);
          }

          const res = await ingestRes.json().catch(() => null);
          if (ingestRes.ok && res?.data) {
            setQueue((prev) =>
              prev.map((q) =>
                q.file === item.file ? { ...q, status: "done" as const, progress: 100 } : q
              )
            );
            if (res.data.aiWarning) {
              alert(`AI description/rename skipped.\n\nThe model provider sent this message:\n${res.data.aiWarning}`);
            }
            onUploadComplete(res.data, item.file.name, item.file);
          } else if (ingestRes.status === 409 && res?.nonExtractable === true) {
            // Non-extractable file — pause this item and surface a prompt.
            // The bytes stay in Drive; confirm re-ingests the same driveFileId
            // and cancel deletes it.
            setQueue((prev) =>
              prev.map((q) =>
                q.file === item.file
                  ? { ...q, status: "needs-confirmation" as const, progress: 0, driveFileId, storageKey }
                  : q
              )
            );
            setPendingConfirmation(item.file);
            reviewRef.current?.onFailed(item.file);
          } else {
            fail(res?.error || "Upload failed");
          }
        } catch (err) {
          fail(err instanceof Error ? err.message : "Upload failed");
        }
      }

      uploadingRef.current = false;
      // The progress modal closes as soon as the last file is processed. It
      // used to hold a checkmark for 0.9s first, on top of the host's Review
      // Attachment dialog — which opens on onUploadComplete and is itself the
      // confirmation — so every upload ended with a second of waiting.
      // Clear completed queue after a brief delay. Leave needs-confirmation
      // items in place so the modal can find them on confirm.
      setTimeout(() => {
        setQueue((prev) => {
          const remaining = prev.filter(
            (q) => q.status === "pending" || q.status === "uploading" || q.status === "needs-confirmation"
          );
          return remaining.length === 0 ? [] : remaining;
        });
      }, 1500);
    },
    [meetingId, sectionId, itemId, onUploadComplete, prefix, uploadBytes, uploadAhead]
  );

  // Files wait here until the consent question is answered. No AI call is
  // made before that — the decision has to precede the disclosure, because a
  // send cannot be undone. The bytes are uploaded meanwhile (see preUpload):
  // storing them is not what the question is about.
  const [awaitingConsent, setAwaitingConsent] = useState<File[] | null>(null);
  // Held when the user picks files before /api/config/public has answered —
  // otherwise consentMode's "ask" default would flash the modal for districts
  // that chose "always" / "never".
  const [pendingPick, setPendingPick] = useState<File[] | null>(null);

  // null until the district setting loads. "ask" shows the modal; "always" /
  // "never" skip it (describe-a-sentence lives only on the ask path).
  const [consentMode, setConsentMode] = useState<"ask" | "always" | "never" | null>(null);
  useEffect(() => {
    // Shared reader, not a bare fetch: an item editor mounts this component
    // twice (public and private attachment rows) alongside two
    // DrivePickerUploads, and each bare fetch was its own trip through the
    // app's most expensive route. They now collapse into one.
    getPublicConfig(prefix)
      .then((data) => {
        // Failing closed here would mean silently uploading without asking.
        // "ask" is the safe fallback: worst case the user answers a question
        // their district had turned off. A null payload is that same case —
        // the shared reader returns null rather than throwing.
        if (!data) return setConsentMode("ask");
        // AI off entirely is "never" as far as this component is concerned:
        // same UI, no question, nothing sent.
        if (data.aiEnabled === false) return setConsentMode("never");
        // Same when the district switched off every file AI (description,
        // renaming and summary): nothing would be sent, so asking would be a
        // question about nothing.
        const f = data.features;
        if (
          f?.aiFileDescriptionEnabled?.enabled === false &&
          f?.aiFileRenameEnabled?.enabled === false &&
          f?.aiAttachmentSummaryEnabled?.enabled === false
        ) {
          return setConsentMode("never");
        }
        const m = data.attachmentConsentMode;
        setConsentMode(m === "always" || m === "never" ? m : "ask");
      })
      .catch(() => setConsentMode("ask"));
  }, [prefix]);

  const enqueueWithConsent = useCallback(
    (files: File[], consent: AttachmentConsent) => {
      const newItems: QueueItem[] = files.map((file) => ({
        file,
        status: "pending" as const,
        progress: 0,
        consent,
      }));
      reviewRef.current?.onQueued(files, consent.aiConsent === true);
      setQueue((prev) => {
        const combined = [
          ...prev.filter((q) => q.status === "pending" || q.status === "uploading" || q.status === "needs-confirmation"),
          ...newItems,
        ];
        if (!uploadingRef.current) {
          setTimeout(() => processQueue(combined), 0);
        }
        return combined;
      });
    },
    [processQueue]
  );

  const startWithMode = useCallback(
    (picked: File[], mode: "ask" | "always" | "never") => {
      const parentPrivate = sectionIsPrivate === true || itemIsPrivate === true;
      // "ask" — always show the modal (private sections warn + optional override).
      // "always" — skip for public; for private, treat like "ask".
      // "never" — never ask, never send, no override path.
      if (mode === "never" || (mode === "always" && !parentPrivate)) {
        enqueueWithConsent(picked, {
          isPrivate: defaultPrivate === true,
          aiConsent: mode === "always",
        });
        return;
      }
      setAwaitingConsent(picked);
      preUpload(picked);
    },
    [enqueueWithConsent, preUpload, sectionIsPrivate, itemIsPrivate, defaultPrivate]
  );

  useEffect(() => {
    if (consentMode === null || !pendingPick) return;
    const picked = pendingPick;
    setPendingPick(null);
    startWithMode(picked, consentMode);
  }, [consentMode, pendingPick, startWithMode]);

  const addFiles = useCallback(
    (files: FileList) => {
      const picked = Array.from(files);
      if (picked.length === 0) return;
      if (consentMode === null) {
        setPendingPick(picked);
        return;
      }
      startWithMode(picked, consentMode);
    },
    [consentMode, startWithMode]
  );

  const handleConfirmNonExtractable = useCallback(() => {
    if (!pendingConfirmation) return;
    const file = pendingConfirmation;
    setPendingConfirmation(null);
    setQueue((prev) => {
      const updated = prev.map((q) =>
        q.file === file
          ? { ...q, status: "pending" as const, progress: 0, confirmNonExtractable: true }
          : q
      );
      if (!uploadingRef.current) {
        setTimeout(() => processQueue(updated), 0);
      }
      return updated;
    });
  }, [pendingConfirmation, processQueue]);

  const handleCancelNonExtractable = useCallback(() => {
    if (!pendingConfirmation) return;
    const file = pendingConfirmation;
    setPendingConfirmation(null);
    // The bytes were already uploaded — clean up the orphan.
    const entry = queue.find((q) => q.file === file);
    if (entry) deletePlaced({ driveFileId: entry.driveFileId, storageKey: entry.storageKey });
    setQueue((prev) => prev.filter((q) => q.file !== file));
  }, [pendingConfirmation, queue, deletePlaced]);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      if (isDemo) return;
      if (e.dataTransfer.files.length > 0) {
        addFiles(e.dataTransfer.files);
      }
    },
    [addFiles, isDemo]
  );

  const handleFileSelect = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      if (e.target.files && e.target.files.length > 0) {
        addFiles(e.target.files);
      }
      e.target.value = "";
    },
    [addFiles]
  );

  // Calculate aggregate progress
  const totalFiles = queue.length;
  const completedFiles = queue.filter((q) => q.status === "done").length;
  const currentIndex = queue.findIndex((q) => q.status === "uploading");
  const currentItem = currentIndex >= 0 ? queue[currentIndex] : null;
  const overallProgress = totalFiles > 0
    ? Math.round(queue.reduce((sum, q) => sum + (q.status === "done" ? 100 : q.progress), 0) / totalFiles)
    : 0;

  // A host reviewing while the file processes shows progress itself.
  const modalOpen = uploading && !reviewWhileProcessing;

  // Mirror each uploading file's progress to that host.
  useEffect(() => {
    const review = reviewRef.current;
    if (!review) return;
    for (const q of queue) {
      if (q.status === "uploading") review.onProgress(q.file, q.progress);
    }
  }, [queue]);
  const modalProgress = totalFiles > 1 ? overallProgress : currentItem?.progress ?? 0;
  const modalFileName = currentItem?.file.name;

  useEffect(() => {
    onOverlayOpenChange?.(!!(modalOpen || awaitingConsent || pendingConfirmation));
  }, [modalOpen, awaitingConsent, pendingConfirmation, onOverlayOpenChange]);

  return (
    <>
      {variant === "icon" ? (
        <button
          type="button"
          title="Upload a file"
          onClick={openPicker}
          disabled={inactive}
          className={iconTriggerClassName ?? ICON_TRIGGER_CLASS}
        >
          <svg className="w-4 h-4 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
          </svg>
        </button>
      ) : (
        <div className="h-full">
      {variant === "row" ? (
        <button
          type="button"
          onClick={openPicker}
          disabled={inactive}
          className={ROW_TRIGGER_CLASS}
        >
          <svg className={ROW_ICON_CLASS} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
          </svg>
          <span className="flex-1">Upload a file</span>
        </button>
      ) : variant === "button" ? (
        // Still a drop target: the tile's one real advantage was that you
        // could drag a file onto it, and that shouldn't be lost with its
        // height.
        <button
          type="button"
          title="Drop a file here or click to upload"
          onDragOver={(e) => { if (inactive) return; e.preventDefault(); setDragOver(true); warmUp(); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          onClick={openPicker}
          disabled={inactive}
          className={fullWidth ? `${BUTTON_TRIGGER_CLASS} w-full` : BUTTON_TRIGGER_CLASS}
          style={dragOver ? { borderColor: "var(--accent-500)", background: "var(--accent-50, rgba(16,185,129,0.05))" } : undefined}
        >
          <Upload className={ROW_ICON_CLASS} strokeWidth={1.75} />
          Upload
        </button>
      ) : (
        <div
          onDragOver={(e) => {
            if (inactive) return;
            e.preventDefault();
            setDragOver(true);
            warmUp();
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          onClick={inactive ? undefined : openPicker}
          className={compact
            ? "h-full rounded-xl max-md:px-3 max-md:py-2 max-md:flex max-md:flex-row max-md:items-center max-md:justify-center max-md:gap-2 p-6 text-center transition-all duration-200 flex flex-col items-center justify-center"
            : "h-full rounded-xl p-6 text-center transition-all duration-200 flex flex-col items-center justify-center"}
          style={{
            border: `2px dashed ${dragOver ? "var(--accent-500)" : "var(--border)"}`,
            background: dragOver ? "var(--accent-50, rgba(16,185,129,0.05))" : "var(--surface)",
            opacity: inactive ? 0.6 : 1,
            cursor: inactive ? "not-allowed" : "pointer",
          }}
        >
          <svg
            className={compact ? "w-5 h-5 shrink-0 max-md:mx-0 md:w-8 md:h-8 md:mx-auto md:mb-2" : "w-8 h-8 mx-auto mb-2"}
            style={{ color: "var(--text-light)" }}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            strokeWidth="1.5"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5"
            />
          </svg>
          <p style={{ color: "var(--text-muted)", fontSize: compact ? "0.8125rem" : "1rem" }} className={compact ? "max-md:m-0" : undefined}>
            {compact ? <span className="max-md:inline md:hidden">Upload file</span> : null}
            {compact ? <span className="hidden md:inline">Drop files here or click to upload</span> : "Drop files here or click to upload"}
          </p>
          <p style={{ color: "var(--text-light)", fontSize: "0.875rem" }} className={compact ? "hidden md:block mt-1" : "mt-1"}>
            PDF, Word, Excel, PowerPoint, Images
          </p>
          {/* Hosted storage has no Drive viewer for Office files — say so before
              the upload, not after. The row variant is a single menu line by
              design, so the caveat only appears on the tile. */}
          {writesTo === "hosted" && (
            <p style={{ color: "var(--text-light)", fontSize: "0.8125rem" }} className={compact ? "hidden md:block mt-1" : "mt-1"}>
              Word, Excel, and PowerPoint files can be downloaded. In-browser preview is available for PDFs and images.
            </p>
          )}
        </div>
      )}
        </div>
      )}

      <input
        ref={inputRef}
        type="file"
        multiple
        onChange={handleFileSelect}
        className="hidden"
        accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.gif"
      />

      {awaitingConsent && (
        <AiConsentModal
          fileNames={awaitingConsent.map((f) => f.name)}
          parentIsPrivate={sectionIsPrivate === true || itemIsPrivate === true}
          defaultPrivate={defaultPrivate ?? true}
          // "never" never reaches this modal. Override is only for ask / always+private.
          canOverride={
            consentMode !== "never" &&
            (role === "SUPERUSER" || role === "PLATFORM_ADMIN" || role === "ADMIN")
          }
          onCancel={() => {
            discardPreUploads(awaitingConsent);
            setAwaitingConsent(null);
          }}
          onConfirm={(consent) => {
            const files = awaitingConsent;
            setAwaitingConsent(null);
            enqueueWithConsent(files, consent);
          }}
        />
      )}

      <UploadProgressModal
        open={modalOpen}
        fileName={modalFileName}
        progress={modalProgress ?? 0}
        totalFiles={totalFiles}
        completedFiles={completedFiles}
      />

      {/* Show errors for failed files */}
      {queue.filter((q) => q.status === "error").map((q, i) => (
        <p key={i} className="mt-2" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>
          {q.file.name}: {q.error}
        </p>
      ))}

      {/* Prompt for non-extractable files. The bytes are already in Drive but
          no attachment exists yet; Upload-without-AI ingests them as-is and
          Cancel deletes the uploaded file. */}
      {/* A real nested Radix Dialog, not a hand-rolled body-portal — its own
          Portal already escapes to <body> the same way, but it also
          registers on Radix's shared focus-trap/layer stack, so the outer
          composer/wizard Dialog's trap recognizes it as "inside" instead of
          yanking focus back the instant an input here gets it. */}
      <DialogPrimitive.Root open={!!pendingConfirmation} onOpenChange={(v) => { if (!v) handleCancelNonExtractable(); }}>
        <DialogPrimitive.Portal>
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ background: "rgba(0,0,0,0.5)" }}
          >
            <DialogPrimitive.Content
              className="w-full max-w-md rounded-2xl overflow-hidden flex flex-col outline-none"
              style={{ background: "var(--card)", boxShadow: "var(--shadow-lg)" }}
            >
              <div className="px-6 py-5" style={{ borderBottom: "1px solid var(--border-light)" }}>
                <DialogPrimitive.Title asChild>
                  <h2
                    className="font-semibold tracking-tight"
                    style={{ fontFamily: "var(--font-display)", color: "var(--primary-900)", fontSize: "1.25rem" }}
                  >
                    File has no readable text
                  </h2>
                </DialogPrimitive.Title>
              </div>
              <div className="px-6 py-5 space-y-3" style={{ fontSize: "0.9375rem", color: "var(--text)" }}>
                <p>
                  <span style={{ fontWeight: 600 }}>{pendingConfirmation?.name}</span> doesn&apos;t contain selectable text. That means:
                </p>
                <ul className="list-disc pl-5 space-y-1" style={{ color: "var(--text-muted)" }}>
                  <li>Screen readers and other assistive tools may be unable to read it (potential ADA issue).</li>
                  <li>The AI can&apos;t generate a description or summary for it.</li>
                  <li>PII can&apos;t be removed before the file is reviewed.</li>
                </ul>
                <p style={{ color: "var(--text-muted)" }}>
                  Consider replacing it with a version that has a real text layer. Otherwise, you can upload it as-is and skip AI review.
                </p>
              </div>
              <div
                className="px-6 py-4 flex items-center justify-end gap-3"
                style={{ borderTop: "1px solid var(--border-light)" }}
              >
                <button
                  onClick={handleCancelNonExtractable}
                  className="px-4 py-2 rounded-lg font-medium transition-colors"
                  style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
                >
                  Cancel
                </button>
                <button
                  onClick={handleConfirmNonExtractable}
                  className="px-4 py-2 rounded-lg font-medium text-white transition-all duration-200 hover:shadow-md"
                  style={{ background: "var(--primary-900)", fontSize: "0.875rem" }}
                >
                  Upload without AI review
                </button>
              </div>
            </DialogPrimitive.Content>
          </div>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
