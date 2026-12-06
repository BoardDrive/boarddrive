"use client";

import { DEMO_SLUG } from "@/lib/demo/constants";
import { useState, useCallback, useEffect, useRef } from "react";
import { Loader2, TriangleAlert } from "lucide-react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useRole } from "@/lib/role-context";
import { getPublicConfig } from "@/lib/public-config";
import { useFeature } from "@/lib/use-feature";
import AiConsentModal, { type AttachmentConsent } from "./ai-consent-modal";
import UploadProgressModal from "./upload-progress-modal";
import { loadPicker, type GooglePickerDoc } from "@/lib/google/picker";
import ConnectDriveDialog from "./connect-drive-dialog";
import { isDrivePickerVisible } from "@/lib/storage/upload-mode";
import GoogleDriveIcon from "./google-drive-icon";

const SUPPORTED_MIME_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.google-apps.document",
  "application/vnd.google-apps.spreadsheet",
  "application/vnd.google-apps.presentation",
  "image/png",
  "image/jpeg",
  "image/gif",
].join(",");

interface DrivePickerUploadProps {
  meetingId: string;
  sectionId: string;
  itemId: string;
  onUploadComplete: (
    attachment: {
      id: string;
      fileName: string;
      description?: string;
      mimeType: string;
      fileSize: number;
      driveFileId: string;
      storageKey?: string | null;
      storageProvider?: string | null;
      url?: string;
      piiCounts?: Record<string, number>;
      isPrivate?: boolean;
      aiConsent?: boolean;
    },
    originalFileName: string
  ) => void;
  disabled?: boolean;
  pickerConfig?: { pickerApiKey: string; appId: string } | null;
  compact?: boolean;
  /** See the matching prop on FileUpload — "row" is a single menu-item line,
   *  "icon" a bare square icon button for an always-visible toolbar (the
   *  add-item composer's inline Attachments toolbar). */
  variant?: "tile" | "row" | "icon" | "button";
  /** Stretch the "button" variant to fill its container — see FileUpload's identical prop. */
  fullWidth?: boolean;
  /** Closed-session state of the parent, used to default and lock AI consent. */
  sectionIsPrivate?: boolean;
  itemIsPrivate?: boolean;
  /** See FileUpload. Description toolbar passes false; Private note passes true. */
  defaultPrivate?: boolean;
  /**
   * Fires true right before the Google Picker opens, false once it closes
   * (picked or cancelled). The Picker is Google's own widget, appended
   * straight to <body> — it never registers on Radix's focus-trap/layer
   * stack the way a nested Radix Dialog does (see the comment on the
   * non-extractable-file confirmation dialog below). When a host renders
   * this inside a modal Radix Dialog, that Dialog's focus trap treats a
   * click into the Picker as focus leaving its boundary and yanks it back
   * mid-click, so nothing in the Picker ever registers a click. The fix
   * lives in the host: flip its Dialog to `modal={false}` for as long as
   * this reports true, which drops the trap (and the outside-pointer
   * blocking) without closing the dialog itself.
   */
  onPickerOpenChange?: (open: boolean) => void;
  /** Override the icon-variant button classes (e.g. composer toolbar radius). */
  iconTriggerClassName?: string;
  /**
   * Server-resolved `fileWritesTo` — same answer `/api/config/public` would
   * give. When provided (alongside `pickerConfig`, which already does this
   * for the Picker keys), this component skips its own client fetch and
   * renders on first paint instead of appearing once that request resolves.
   */
  fileWritesTo?: "hosted" | "drive";
  /** Server-resolved `driveUploadsEnabled` capability state — same reasoning as above. */
  driveUploadsEnabled?: boolean;
  /**
   * Server-resolved `googleDriveConfigured` — whether the DISTRICT Shared Drive
   * is set up. Distinct from `pickerConfig`, which is only the platform keys the
   * Picker widget needs: a hosted district can pick from a user's own Drive with
   * no Shared Drive at all. Only consulted when writes go to Drive.
   */
  googleDriveConfigured?: boolean;
}

const ROW_TRIGGER_CLASS =
  "w-full flex items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-foreground transition-colors hover:bg-muted disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-transparent";
const ICON_TRIGGER_CLASS =
  "shrink-0 px-2 py-1 rounded transition-colors hover:bg-black/5 disabled:opacity-40 disabled:cursor-not-allowed";
/** Outlined, one-word — matches the item editor's other secondary buttons. */
const BUTTON_TRIGGER_CLASS =
  "inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-card px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:bg-card";
const DRIVE_ICON_SMALL = <GoogleDriveIcon className="w-4 h-4" />;
const DRIVE_ICON_ROW = <GoogleDriveIcon className="w-4 h-4 shrink-0" />;

interface PickerKeys {
  pickerApiKey: string;
  appId: string;
}

export default function DrivePickerUpload(props: DrivePickerUploadProps) {
  const { tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const [pickerKeys, setPickerKeys] = useState<PickerKeys | null | undefined>(
    props.pickerConfig !== undefined ? props.pickerConfig : undefined
  );
  const [fileWritesTo, setFileWritesTo] = useState<"hosted" | "drive" | null>(
    props.fileWritesTo !== undefined ? props.fileWritesTo : null
  );
  // Tracked separately from pickerKeys on purpose: "the Picker widget can run"
  // (platform keys) and "this district has a Shared Drive" (service account +
  // root folder) are different questions, and only the latter is a write
  // target. Folding them together is what used to hide the Picker from every
  // hosted district.
  const [driveConfigured, setDriveConfigured] = useState<boolean | null>(
    props.googleDriveConfigured !== undefined ? props.googleDriveConfigured : null
  );
  const uploadsFeature = useFeature(prefix, "driveUploadsEnabled");
  const uploadsEnabled = props.driveUploadsEnabled ?? uploadsFeature.enabled;

  useEffect(() => {
    // All server-resolved — nothing left to fetch.
    if (
      props.fileWritesTo !== undefined &&
      props.pickerConfig !== undefined &&
      props.googleDriveConfigured !== undefined
    ) {
      return;
    }
    getPublicConfig(prefix)
      .then((data) => {
        if (!data) return;
        if (props.fileWritesTo === undefined) {
          setFileWritesTo(data.fileWritesTo === "drive" ? "drive" : "hosted");
        }
        if (props.googleDriveConfigured === undefined) {
          setDriveConfigured(!!data.googleDriveConfigured);
        }
        if (props.pickerConfig !== undefined) return;
        if (data.googlePickerApiKey && data.googleAppId) {
          setPickerKeys({ pickerApiKey: data.googlePickerApiKey, appId: data.googleAppId });
        } else {
          setPickerKeys(null);
        }
      })
      .catch(() => {
        if (props.fileWritesTo === undefined) setFileWritesTo("hosted");
        if (props.googleDriveConfigured === undefined) setDriveConfigured(false);
        if (props.pickerConfig === undefined) setPickerKeys(null);
      });
  }, [props.pickerConfig, props.fileWritesTo, props.googleDriveConfigured, prefix]);

  if (!uploadsEnabled) return null;
  if (fileWritesTo === null || pickerKeys === undefined || driveConfigured === null) {
    return null;
  }
  if (
    !isDrivePickerVisible({
      fileWritesTo,
      googleDriveConfigured: driveConfigured,
      pickerReady: pickerKeys !== null,
    })
  ) {
    return null;
  }
  if (pickerKeys === null) return null;

  const tile = <DrivePickerUploadInner {...props} pickerKeys={pickerKeys} />;
  if (!props.compact) return tile;
  return <div className="aspect-[4/1] md:aspect-square relative">{tile}</div>;
}

function DrivePickerUploadInner({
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
  onPickerOpenChange,
  iconTriggerClassName,
  pickerKeys,
}: DrivePickerUploadProps & { pickerKeys: PickerKeys }) {
  const { tenantSlug, role } = useRole();
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentFileName, setCurrentFileName] = useState("");
  const [error, setError] = useState("");
  // The picker-token fetch happens before anything is on screen. Without this
  // the trigger looked untouched for that round trip and a second click opened
  // a second Picker. The ref is the real guard (state is stale within one tick);
  // `opening` is what the triggers draw.
  const [opening, setOpening] = useState(false);
  const openingRef = useRef(false);
  /**
   * The Picker needs the user's OWN Google Drive grant. Sign-in no longer asks
   * for it (src/lib/google/drive-access.ts), so the first pick is where it is
   * requested — and a magic-link or password user has no Google account at
   * all. Either way /api/drive/picker-token refuses, and the connect step is
   * the way forward (it also links a Google account to an existing user, via
   * allowDangerousEmailAccountLinking), so it gets its own state and is
   * offered as an action instead of an error string.
   */
  const [needsGoogleLink, setNeedsGoogleLink] = useState(false);
  const isDemo = tenantSlug === DEMO_SLUG;
  const [pickerReady, setPickerReady] = useState(isDemo);
  const [pendingConfirmation, setPendingConfirmation] = useState<GooglePickerDoc | null>(null);
  const [awaitingConsent, setAwaitingConsent] = useState<GooglePickerDoc | null>(null);
  // Retained so the non-extractable retry re-sends the same answers rather
  // than silently defaulting.
  const [grantedConsent, setGrantedConsent] = useState<AttachmentConsent | null>(null);
  // null until the district setting loads — see file-upload.tsx for why.
  const [consentMode, setConsentMode] = useState<"ask" | "always" | "never" | null>(null);
  const [pendingPick, setPendingPick] = useState<GooglePickerDoc | null>(null);
  const processingRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // The Picker's callback has to reach the CURRENT handleFilePicked, not the
  // one that existed when openPicker was last memoized. Without this the
  // memo's dep list would have to include handleFilePicked, which changes
  // every render and would rebuild the Picker constantly — so it was omitted
  // instead, and the callback captured a stale closure.
  //
  // That was a live bug, not a lint technicality: `consentMode` starts null
  // and is filled in by a fetch, but none of openPicker's dependencies change
  // when it lands. So a picker opened after the setting loaded still ran the
  // consentMode === null branch and routed every pick through
  // setPendingPick — the "we don't know the district's answer yet" path —
  // even for a district whose answer had long since arrived.
  const handleFilePickedRef = useRef<(doc: GooglePickerDoc) => void>(() => {});

  useEffect(() => {
    getPublicConfig(tenantSlug ? `/${tenantSlug}` : "")
      .then((data) => {
        // Falling back to "ask" rather than to a silent send: worst case the
        // user answers a question their district had switched off. A null
        // payload is that same case — the shared reader returns null rather
        // than throwing.
        if (!data) return setConsentMode("ask");
        // AI off entirely behaves as "never" here: no question, nothing sent.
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
  }, [tenantSlug]);

  // Load Google Picker API script
  useEffect(() => {
    if (isDemo) return;
    loadPicker(() => setPickerReady(true));
  }, [isDemo]);

  // Safety net for onPickerOpenChange: if this unmounts while the Picker is
  // still reported open (e.g. the host closes the whole modal mid-pick),
  // tell the host it's closed so it doesn't stay stuck with its own Dialog
  // permanently un-trapped.
  useEffect(() => {
    return () => { onPickerOpenChange?.(false); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openPicker = useCallback(async () => {
    if (!pickerReady || loading || disabled || isDemo || openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setError("");
    setNeedsGoogleLink(false);

    try {
      // Get user's access token
      const tokenRes = await fetch(`${tenantSlug ? `/${tenantSlug}` : ""}/api/drive/picker-token`);
      const tokenData = await tokenRes.json();
      if (!tokenRes.ok || !tokenData.data?.accessToken) {
        // No linked Google account at all — offer the fix instead of an error.
        // Any other failure (expired grant, refresh failure) still reads as one.
        setNeedsGoogleLink(true);
        return;
      }

      const { ViewId, DocsView, Feature } = window.google.picker;

      const myDriveView = new DocsView(ViewId.DOCS)
        .setIncludeFolders(true)
        .setSelectFolderEnabled(false)
        .setOwnedByMe(true)
        .setMode("LIST")
        .setMimeTypes(SUPPORTED_MIME_TYPES)
        .setLabel("My Drive");

      const recentView = new DocsView(ViewId.DOCS)
        .setMode("LIST")
        .setMimeTypes(SUPPORTED_MIME_TYPES)
        .setLabel("Recent");

      const starredView = new DocsView(ViewId.DOCS)
        .setStarred(true)
        .setMode("LIST")
        .setMimeTypes(SUPPORTED_MIME_TYPES)
        .setLabel("Starred");

      const sharedView = new DocsView(ViewId.DOCS)
        .setOwnedByMe(false)
        .setMode("LIST")
        .setMimeTypes(SUPPORTED_MIME_TYPES)
        .setLabel("Shared with me");

      const picker = new window.google.picker.PickerBuilder()
        .setOAuthToken(tokenData.data.accessToken)
        .setDeveloperKey(pickerKeys.pickerApiKey)
        .setAppId(pickerKeys.appId)
        .setTitle("Select a file to attach")
        .addView(myDriveView)
        .addView(recentView)
        .addView(starredView)
        .addView(sharedView)
        .enableFeature(Feature.SUPPORT_DRIVES)
        .setCallback((data: { action: string; docs?: GooglePickerDoc[] }) => {
          // PICKED and CANCEL both mean the widget is closing itself —
          // LOADED fires once it's ready and isn't a close.
          if (data.action === window.google.picker.Action.PICKED || data.action === window.google.picker.Action.CANCEL) {
            onPickerOpenChange?.(false);
          }
          if (
            data.action === window.google.picker.Action.PICKED &&
            data.docs?.[0]
          ) {
            handleFilePickedRef.current(data.docs[0]);
          }
        })
        .build();

      onPickerOpenChange?.(true);
      picker.setVisible(true);
    } catch (err) {
      console.error("Picker error:", err);
      setError("Failed to open Google Drive picker");
    } finally {
      openingRef.current = false;
      setOpening(false);
    }
  }, [pickerReady, loading, disabled, isDemo, tenantSlug, pickerKeys.pickerApiKey, pickerKeys.appId, onPickerOpenChange]);

  const copyFromDrive = async (
    doc: GooglePickerDoc,
    consent: AttachmentConsent,
    confirmNonExtractable = false
  ) => {
    setLoading(true);
    setProgress(0);
    setCurrentFileName(doc.name);

    let current = 0;
    processingRef.current = setInterval(() => {
      current += (95 - current) * 0.04;
      setProgress(Math.round(current));
      if (current >= 94.5 && processingRef.current) {
        clearInterval(processingRef.current);
      }
    }, 200);

    try {
      const res = await fetch(`${tenantSlug ? `/${tenantSlug}` : ""}/api/drive/copy-from-drive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceFileId: doc.id,
          fileName: doc.name,
          mimeType: doc.mimeType,
          meetingId,
          sectionId,
          itemId,
          confirmNonExtractable: confirmNonExtractable || undefined,
          aiConsent: consent.aiConsent,
          isPrivate: consent.isPrivate,
          ...(consent.declinedDescription
            ? { declinedDescription: consent.declinedDescription }
            : {}),
        }),
      });

      if (processingRef.current) clearInterval(processingRef.current);
      setProgress(100);

      const data = await res.json();

      if (res.ok) {
        // No "done" pause: the host opens its Review Attachment dialog on
        // this call, which is the confirmation.
        onUploadComplete(data.data, doc.name);
        setLoading(false);
        setProgress(0);
      } else if (res.status === 409 && data?.nonExtractable === true) {
        // First-pass rejection — surface the prompt and let the user choose.
        // Nothing was committed server-side, so simply hide the progress UI.
        setPendingConfirmation(doc);
        setLoading(false);
        setProgress(0);
      } else {
        setError(data.error || "Failed to import file");
        setLoading(false);
        setProgress(0);
      }
    } catch (err) {
      if (processingRef.current) clearInterval(processingRef.current);
      console.error("Copy from drive error:", err);
      setError("Failed to import file from Drive");
      setLoading(false);
      setProgress(0);
    }
  };

  // Hold the picked file until consent is answered — nothing is copied and no
  // AI call is made before that. "always" + private is treated like "ask";
  // "never" never asks and never offers an override.
  const parentPrivate = sectionIsPrivate === true || itemIsPrivate === true;

  useEffect(() => {
    if (consentMode === null || !pendingPick) return;
    const doc = pendingPick;
    setPendingPick(null);
    if (consentMode === "never" || (consentMode === "always" && !parentPrivate)) {
      const consent: AttachmentConsent = {
        isPrivate: defaultPrivate === true,
        aiConsent: consentMode === "always",
      };
      setGrantedConsent(consent);
      void copyFromDrive(doc, consent, false);
    } else {
      setAwaitingConsent(doc);
    }
    // copyFromDrive closes over current props; only re-run when mode/pick change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [consentMode, pendingPick, parentPrivate]);

  const handleFilePicked = (doc: GooglePickerDoc) => {
    if (consentMode === null) {
      setPendingPick(doc);
      return;
    }
    if (consentMode === "never" || (consentMode === "always" && !parentPrivate)) {
      const consent: AttachmentConsent = {
        isPrivate: defaultPrivate === true,
        aiConsent: consentMode === "always",
      };
      setGrantedConsent(consent);
      void copyFromDrive(doc, consent, false);
      return;
    }
    setAwaitingConsent(doc);
  };
  // Assigned in an effect, not during render: a render-phase write is not
  // safe under concurrent rendering, and the Picker callback only ever fires
  // from user interaction long after commit. Same pattern as onSavedRef in
  // drive-folder-setup-modal.
  useEffect(() => {
    handleFilePickedRef.current = handleFilePicked;
  });

  const handleConfirmNonExtractable = async () => {
    if (!pendingConfirmation || !grantedConsent) return;
    const doc = pendingConfirmation;
    setPendingConfirmation(null);
    await copyFromDrive(doc, grantedConsent, true);
  };

  const handleCancelNonExtractable = () => {
    setPendingConfirmation(null);
  };

  const busy = loading || opening;
  const driveIconSmall = opening ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : DRIVE_ICON_SMALL;
  const driveIconRow = opening ? <Loader2 className="w-4 h-4 shrink-0 animate-spin" aria-hidden /> : DRIVE_ICON_ROW;

  const boxStyle = {
    border: "2px dashed var(--border)",
    background: "var(--surface)",
  };

  if (error) {
    // The message is shown, and the control stays live: opening the picker
    // again clears the error, so a transient failure is a retry, not a dead end.
    const retryHint = `${error} Try again.`;
    if (variant === "icon") {
      return (
        <span className="inline-flex items-center gap-1.5">
          <button type="button" title={retryHint} aria-label={retryHint} onClick={openPicker} className={ICON_TRIGGER_CLASS}>
            <svg className="w-4 h-4" style={{ color: "var(--danger)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
            </svg>
          </button>
          <span role="alert" style={{ color: "var(--danger)", fontSize: "0.75rem" }}>{error}</span>
        </span>
      );
    }
    if (variant === "row") {
      return (
        <button type="button" onClick={openPicker} className={ROW_TRIGGER_CLASS}>
          <svg className="w-4 h-4 shrink-0" style={{ color: "var(--danger)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
          </svg>
          <span className="flex-1" role="alert" style={{ color: "var(--danger)" }}>{error} Click to try again.</span>
        </button>
      );
    }
    if (variant === "button") {
      return (
        <div className={fullWidth ? "w-full" : undefined}>
          <button type="button" onClick={openPicker} className={fullWidth ? `${BUTTON_TRIGGER_CLASS} w-full` : BUTTON_TRIGGER_CLASS}>
            <TriangleAlert className="w-4 h-4 shrink-0" style={{ color: "var(--danger)" }} strokeWidth={1.75} />
            Drive: try again
          </button>
          <p role="alert" className="mt-1" style={{ color: "var(--danger)", fontSize: "0.8125rem" }}>{error}</p>
        </div>
      );
    }
    return (
      <div className="h-full">
        <div
          className="w-full h-full rounded-xl p-6 text-center flex flex-col items-center justify-center"
          style={boxStyle}
        >
          <div className="flex flex-col items-center gap-2">
            <svg className="w-6 h-6" style={{ color: "var(--danger)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
            </svg>
            <p role="alert" style={{ color: "var(--danger)", fontSize: "0.875rem" }} className="text-center">
              {error}
            </p>
            <button
              type="button"
              onClick={openPicker}
              className="px-3 py-1.5 rounded-lg text-sm font-medium transition-colors"
              style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--text-muted)" }}
            >
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <UploadProgressModal
        open={loading}
        fileName={currentFileName}
        progress={progress}
        totalFiles={1}
        completedFiles={0}
      />
      {variant === "icon" ? (
        <button
          type="button"
          title="Choose from Drive"
          onClick={openPicker}
          disabled={disabled || busy || !pickerReady || isDemo}
          className={iconTriggerClassName ?? ICON_TRIGGER_CLASS}
        >
          {driveIconSmall}
        </button>
      ) : (
        <div className="h-full">
      {variant === "row" ? (
        <button
          type="button"
          onClick={openPicker}
          disabled={disabled || busy || !pickerReady || isDemo}
          className={ROW_TRIGGER_CLASS}
        >
          {driveIconRow}
          <span className="flex-1">{opening ? "Opening Drive…" : "Choose from Drive"}</span>
        </button>
      ) : variant === "button" ? (
        <button
          type="button"
          title="Choose from Drive"
          onClick={openPicker}
          disabled={disabled || busy || !pickerReady || isDemo}
          className={fullWidth ? `${BUTTON_TRIGGER_CLASS} w-full` : BUTTON_TRIGGER_CLASS}
        >
          {driveIconSmall}
          {opening ? "Opening…" : "Drive"}
        </button>
      ) : (
      <button
        type="button"
        onClick={openPicker}
        disabled={disabled || busy || !pickerReady || isDemo}
        className={compact
          ? "w-full h-full rounded-xl max-md:px-3 max-md:py-2 max-md:flex max-md:flex-row max-md:items-center max-md:justify-center max-md:gap-2 p-6 text-center transition-all duration-200 cursor-pointer flex flex-col items-center justify-center"
          : "w-full h-full rounded-xl p-6 text-center transition-all duration-200 cursor-pointer flex flex-col items-center justify-center"}
        style={{
          ...boxStyle,
          opacity: disabled || busy || !pickerReady || isDemo ? 0.6 : 1,
        }}
      >
        {opening ? (
          <Loader2
            className={compact ? "w-5 h-5 shrink-0 max-md:mx-0 md:w-8 md:h-8 md:mx-auto md:mb-2 animate-spin" : "w-8 h-8 mx-auto mb-2 animate-spin"}
            style={{ color: "var(--text-muted)" }}
            aria-hidden
          />
        ) : (
        <svg
          className={compact ? "w-5 h-5 shrink-0 max-md:mx-0 md:w-8 md:h-8 md:mx-auto md:mb-2" : "w-8 h-8 mx-auto mb-2"}
          viewBox="0 0 87.3 78"
        >
          <path fill="#0066DA" d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8H1.05c0 1.6.4 3.2 1.2 4.6z" />
          <path fill="#00AC47" d="m43.65 25-13.75-23.8c-1.35.8-2.5 1.9-3.3 3.3L1.2 42.5c-.8 1.4-1.2 3-1.2 4.6h27.5z" />
          <path fill="#EA4335" d="M73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-3 1.2-4.6H59.85l6.85 11.8z" />
          <path fill="#00832D" d="M43.65 25 29.9 1.2C28.55 2 27.4 3.1 26.6 4.5L1.2 42.5c-.8 1.4-1.2 3-1.2 4.6h27.5z" />
          <path fill="#2684FC" d="m59.8 53h27.45c0-1.6-.4-3.2-1.2-4.6L73.6 27.5c-.8-1.4-1.95-2.5-3.3-3.3L56.55 48z" />
          <path fill="#FFBA00" d="M43.65 25 57.4 1.2c-1.35-.8-2.9-1.2-4.5-1.2H34.4c-1.6 0-3.15.45-4.5 1.2z" />
        </svg>
        )}
        <p style={{ color: "var(--text-muted)", fontSize: compact ? "0.8125rem" : "1rem" }} className={compact ? "max-md:truncate max-md:m-0" : undefined}>
          {opening ? (
            "Opening Google Drive…"
          ) : compact ? (
            <>
              <span className="max-md:inline md:hidden">Google Drive</span>
              <span className="hidden md:inline">Pick from Google Drive</span>
            </>
          ) : (
            "Pick from Google Drive"
          )}
        </p>
        <p
          style={{ color: "var(--text-light)", fontSize: "0.875rem" }}
          className={compact ? "hidden md:block mt-1" : "mt-1"}
        >
          Select a file from your Drive account
        </p>
      </button>
      )}
        </div>
      )}

      {/* Pre-upload prompt for non-extractable files. Shown before the file is
          copied to the meeting's Drive folder; user picks Upload-without-AI
          or Cancel. */}
      {awaitingConsent && (
        <AiConsentModal
          fileNames={[awaitingConsent.name]}
          parentIsPrivate={sectionIsPrivate === true || itemIsPrivate === true}
          defaultPrivate={defaultPrivate ?? true}
          canOverride={
            consentMode !== "never" &&
            (role === "SUPERUSER" || role === "PLATFORM_ADMIN" || role === "ADMIN")
          }
          onCancel={() => setAwaitingConsent(null)}
          onConfirm={(consent) => {
            const doc = awaitingConsent;
            setAwaitingConsent(null);
            setGrantedConsent(consent);
            void copyFromDrive(doc, consent, false);
          }}
        />
      )}

      {/* A real nested Radix Dialog, not a hand-rolled body-portal — see the
          matching comment in file-upload.tsx for why this specifically fixes
          the outer composer/wizard Dialog's focus trap yanking focus back. */}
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

      <ConnectDriveDialog
        open={needsGoogleLink}
        onOpenChange={setNeedsGoogleLink}
        prefix={tenantSlug ? `/${tenantSlug}` : ""}
      />
    </>
  );
}
