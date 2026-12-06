"use client";

import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import GenerateNarrativeModal from "./generate-narrative-modal";
import GoogleDriveIcon from "./google-drive-icon";
import { useRole } from "@/lib/role-context";
import { formatMinutesDate } from "@/lib/minutes-date";
import { formatExportedAt } from "@/lib/minutes/google-doc-export";
import { uploadHostedMinutes } from "@/lib/storage/client-upload";
import { getPublicConfig } from "@/lib/public-config";
import { DRIVE_ACCESS_REQUIRED } from "@/lib/google/drive-access";
import ConnectDriveDialog from "./connect-drive-dialog";


interface MinutesModalProps {
  meetingId: string;
  meetingDate: string;
  meetingTitle: string;
  /** Open directly to a specific view, skipping the options screen. */
  initialView?: View;
  /** After approved minutes are filed — the minutes page refreshes its card. */
  onFiled?: () => void;
  onClose: () => void;
}

type View = "options" | "upload";

/**
 * The upload runs in three steps rather than one drop zone.
 *
 *   target — which meeting do these minutes cover?
 *   file   — the drop zone and the Drive picker
 *   review — what the AI date check found, when it found a problem
 *
 * The first step exists because of a specific, repeated mistake: minutes for
 * the December 10 meeting get approved on December 25, and the secretary — who
 * is looking at the December 25 meeting when the approval happens — files them
 * there. Nothing about the old single-screen flow ever asked which meeting the
 * document was a record of, so there was no moment at which the mistake could
 * be noticed.
 */
type Step = "target" | "file" | "review";

interface MeetingOption {
  id: string;
  title: string;
  date: string;
}

interface DateCheckResult {
  verdict: "match" | "mismatch" | "unknown";
  meetingDate: string;
  detectedDate: string | null;
  approvalDate: string | null;
  quote: string | null;
  confidence: "high" | "medium" | "low" | null;
  note: string | null;
}

/** A file the uploader has chosen but that hasn't been sent to the meeting yet. */
type Pending =
  | { kind: "file"; file: File }
  | { kind: "drive"; sourceFileId: string; mimeType: string; fileName: string | null };

export default function MinutesModal({
  meetingId,
  meetingDate,
  meetingTitle,
  initialView,
  onFiled,
  onClose,
}: MinutesModalProps) {
  const { isProEnabled, tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const [view, setView] = useState<View>(initialView ?? (isProEnabled ? "options" : "upload"));
  const [step, setStep] = useState<Step>("target");
  const [showGenerate, setShowGenerate] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerReady, setPickerReady] = useState(false);
  const [pickerApiKey, setPickerApiKey] = useState<string | null>(null);
  const [pickerAppId, setPickerAppId] = useState<string | null>(null);
  const [fileWritesTo, setFileWritesTo] = useState<"hosted" | "drive">("hosted");
  const [tenantId, setTenantId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Which meeting these minutes cover ──────────────────────────────────────
  const [meetingOptions, setMeetingOptions] = useState<MeetingOption[]>([
    { id: meetingId, title: meetingTitle, date: meetingDate },
  ]);
  const [targetMeetingId, setTargetMeetingId] = useState(meetingId);

  // ── Optional AI date check ─────────────────────────────────────────────────
  const [dateCheckAvailable, setDateCheckAvailable] = useState(false);
  const [dateCheckOn, setDateCheckOn] = useState(true);
  const [checking, setChecking] = useState(false);
  const [review, setReview] = useState<DateCheckResult | null>(null);
  /** Held across the review step so "Upload anyway" doesn't re-ask for the file. */
  const [pending, setPending] = useState<Pending | null>(null);

  // ── What is already on file ───────────────────────────────────────────────
  // A meeting keeps ONE approved copy, so filing replaces it — say so before
  // the file is chosen, not after. Soft-fails: without it the dialog is the
  // plain upload.
  const [existing, setExisting] = useState<{ fileName: string; createdAt: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`${prefix}/api/meetings/${targetMeetingId}/minutes-file`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        const first = Array.isArray(json?.data) ? json.data[0] : null;
        if (cancelled) return;
        setExisting(first ? { fileName: first.fileName, createdAt: first.createdAt } : null);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [prefix, targetMeetingId]);

  const target = useMemo(
    () => meetingOptions.find((m) => m.id === targetMeetingId),
    [meetingOptions, targetMeetingId]
  );
  const targetDate = target?.date ?? meetingDate;
  const targetTitle = target?.title ?? meetingTitle;
  const filingElsewhere = targetMeetingId !== meetingId;

  // Load picker keys and capability flags from API
  useEffect(() => {
    getPublicConfig(prefix)
      .then((data) => {
        if (!data) return;
        setPickerApiKey(data.googlePickerApiKey ?? null);
        setPickerAppId(data.googleAppId ?? null);
        setFileWritesTo(data.fileWritesTo === "drive" ? "drive" : "hosted");
        setTenantId(typeof data.tenantId === "string" ? data.tenantId : null);
        const features = data.features as
          | Record<string, { enabled?: boolean }>
          | undefined;
        setDateCheckAvailable(features?.aiMinutesDateCheckEnabled?.enabled === true);
      })
      .catch(() => {});
  }, [prefix]);

  // The meetings this file could be filed under. Falls back to the meeting
  // that opened the modal, so the picker still works if the list can't load.
  useEffect(() => {
    let cancelled = false;
    fetch(`${prefix}/api/meetings/clone-sources`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled || !Array.isArray(json?.data)) return;
        const rows = (json.data as MeetingOption[]).map((m) => ({
          id: m.id,
          title: m.title,
          date: m.date,
        }));
        // The list is capped at the 50 most recent meetings, so the one the
        // secretary is standing in isn't guaranteed to be in it.
        setMeetingOptions(
          rows.some((m) => m.id === meetingId)
            ? rows
            : [{ id: meetingId, title: meetingTitle, date: meetingDate }, ...rows]
        );
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [prefix, meetingId, meetingTitle, meetingDate]);

  // Load Google Picker script only when new minutes writes go to Drive.
  useEffect(() => {
    if (fileWritesTo !== "drive") return;
    if (typeof window === "undefined") return;
    if (window.google?.picker) { setPickerReady(true); return; }
    const existing = document.querySelector('script[src="https://apis.google.com/js/api.js"]');
    if (existing) {
      existing.addEventListener("load", () => window.gapi.load("picker", () => setPickerReady(true)));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.async = true;
    script.onload = () => window.gapi.load("picker", () => setPickerReady(true));
    document.body.appendChild(script);
  }, [fileWritesTo]);

  const minutesUrl = `${prefix}/api/meetings/${targetMeetingId}/minutes-file`;

  useEffect(() => {
    if (done) onFiled?.();
    // Once per filing; onFiled is a fresh closure on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);

  /** Send the chosen file to the target meeting's Records folder. */
  const doUpload = useCallback(async (pending: Pending) => {
    setUploading(true);
    setProgress(0);
    setError(null);

    if (fileWritesTo === "hosted" && pending.kind === "file") {
      if (!tenantId) {
        setError("Hosted file storage is not available.");
        setUploading(false);
        return;
      }
      try {
        const uploaded = await uploadHostedMinutes({
          file: pending.file,
          meetingId: targetMeetingId,
          handleUploadUrl: `${prefix}/api/storage/upload-token`,
          onProgress: (pct) => setProgress(Math.round(pct * 0.9)),
        });
        const res = await fetch(minutesUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            storageKey: uploaded.pathname,
            fileName: pending.file.name,
            mimeType: pending.file.type || "application/octet-stream",
          }),
        });
        if (res.ok) {
          setProgress(100);
          setDone(true);
        } else {
          const json = await res.json().catch(() => null);
          setError(json?.error ?? "Upload failed.");
          setUploading(false);
        }
      } catch {
        setError("Upload failed. Please try again.");
        setUploading(false);
      }
      return;
    }

    if (pending.kind === "drive") {
      setProgress(10);
      let current = 10;
      const interval = setInterval(() => {
        current += (90 - current) * 0.05;
        setProgress(Math.round(current));
        if (current >= 89) clearInterval(interval);
      }, 200);
      try {
        const res = await fetch(minutesUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sourceFileId: pending.sourceFileId,
            mimeType: pending.mimeType,
          }),
        });
        clearInterval(interval);
        if (res.ok) {
          setProgress(100);
          setDone(true);
        } else {
          const json = await res.json().catch(() => null);
          setError(json?.error ?? "Upload failed.");
          setUploading(false);
        }
      } catch {
        clearInterval(interval);
        setError("Upload failed. Please try again.");
        setUploading(false);
      }
      return;
    }

    const formData = new FormData();
    formData.append("file", pending.file);
    const xhr = new XMLHttpRequest();
    let processing: ReturnType<typeof setInterval> | null = null;
    // Phase 1: real progress of the file bytes reaching our server (0–90%).
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 90));
    };
    // Phase 2: the bytes are in; the server is now pushing the file to Drive
    // and recording it. We can't measure that work, so creep 90 → 99 until the
    // response lands instead of leaving the bar frozen at 90%.
    xhr.upload.onload = () => {
      setProgress(90);
      let current = 90;
      processing = setInterval(() => {
        current += (99 - current) * 0.08;
        setProgress(Math.round(current));
        if (current >= 98.5 && processing) clearInterval(processing);
      }, 200);
    };
    xhr.onload = () => {
      if (processing) clearInterval(processing);
      if (xhr.status === 200 || xhr.status === 201) {
        setProgress(100);
        setDone(true);
      } else {
        try {
          const res = JSON.parse(xhr.responseText);
          setError(res.error ?? "Upload failed. Please try again.");
        } catch {
          setError("Upload failed. Please try again.");
        }
        setUploading(false);
      }
    };
    xhr.onerror = () => {
      if (processing) clearInterval(processing);
      setError("Upload failed. Please try again.");
      setUploading(false);
    };
    xhr.open("POST", minutesUrl);
    xhr.send(formData);
  }, [minutesUrl, fileWritesTo, tenantId, prefix, targetMeetingId]);

  /**
   * Ask the server what date the first page of this document names.
   *
   * Soft-fails to "unknown": a check that couldn't run must not block an
   * upload that is probably fine, and the uploader is told which of the two
   * happened rather than being shown a silent green light.
   */
  const runDateCheck = useCallback(async (pending: Pending): Promise<DateCheckResult> => {
    const fallback: DateCheckResult = {
      verdict: "unknown",
      meetingDate: targetDate,
      detectedDate: null,
      approvalDate: null,
      quote: null,
      confidence: null,
      note: "The date check didn't finish. You can still upload.",
    };
    try {
      const res =
        pending.kind === "file"
          ? await (() => {
              const fd = new FormData();
              fd.append("file", pending.file);
              return fetch(`${minutesUrl}/date-check`, { method: "POST", body: fd });
            })()
          : await fetch(`${minutesUrl}/date-check`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                sourceFileId: pending.sourceFileId,
                mimeType: pending.mimeType,
                fileName: pending.fileName,
              }),
            });
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        return { ...fallback, note: json?.error ?? fallback.note };
      }
      const json = await res.json();
      return (json?.data as DateCheckResult) ?? fallback;
    } catch {
      return fallback;
    }
  }, [minutesUrl, targetDate]);

  /** Entry point for both pick methods: review first when asked, then upload. */
  const submit = useCallback(async (pending: Pending) => {
    setError(null);
    if (!dateCheckAvailable || !dateCheckOn) {
      await doUpload(pending);
      return;
    }
    setChecking(true);
    const result = await runDateCheck(pending);
    setChecking(false);
    setReview(result);
    if (result.verdict === "match") {
      await doUpload(pending);
      return;
    }
    // Anything other than a clean match stops and shows what was found. The
    // pending file is held so "Upload anyway" doesn't ask for it again.
    setPending(pending);
    setStep("review");
  }, [dateCheckAvailable, dateCheckOn, doUpload, runDateCheck]);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) submit({ kind: "file", file });
  }, [submit]);

  // First pick from their own Drive asks Google for access — explained first.
  const [needsDriveAccess, setNeedsDriveAccess] = useState(false);
  // The token fetch runs before the Picker is on screen. The ref refuses a
  // same-tick double-click; `openingPicker` is what the button draws.
  const [openingPicker, setOpeningPicker] = useState(false);
  const openingPickerRef = useRef(false);

  const openDrivePicker = useCallback(async () => {
    if (!pickerReady || openingPickerRef.current) return;
    if (!pickerApiKey || !pickerAppId) {
      setError("Google Drive picking isn't set up for this deployment. Upload the file from your computer instead.");
      return;
    }
    openingPickerRef.current = true;
    setOpeningPicker(true);
    setError(null);
    try {
      const tokenRes = await fetch(`${prefix}/api/drive/picker-token`);
      const tokenData = await tokenRes.json();
      // First use of their own Drive — see src/lib/google/drive-access.ts.
      if (tokenData?.code === DRIVE_ACCESS_REQUIRED) {
        setNeedsDriveAccess(true);
        return;
      }
      if (!tokenRes.ok || !tokenData.data?.accessToken) {
        setError("Failed to access Google Drive. Please sign out and back in.");
        return;
      }
      const { DocsView, Feature } = window.google.picker;
      const myDrive = new DocsView().setIncludeFolders(true).setSelectFolderEnabled(false);
      const recent = new DocsView().setOwnedByMe(true);
      const starred = new DocsView().setStarred(true);
      const shared = new DocsView(window.google.picker.ViewId.DOCS).setOwnedByMe(false);

      const picker = new window.google.picker.PickerBuilder()
        .setOAuthToken(tokenData.data.accessToken)
        .setDeveloperKey(pickerApiKey)
        .setAppId(pickerAppId)
        .setTitle("Select minutes file")
        .addView(myDrive)
        .addView(recent)
        .addView(starred)
        .addView(shared)
        .enableFeature(Feature.SUPPORT_DRIVES)
        .setCallback((data) => {
          if (data.action === window.google.picker.Action.PICKED && data.docs?.[0]) {
            const doc = data.docs[0];
            void submit({
              kind: "drive",
              sourceFileId: doc.id,
              mimeType: doc.mimeType,
              fileName: doc.name ?? null,
            });
          }
        })
        .build();
      picker.setVisible(true);
    } catch {
      setError("Failed to open Google Drive picker.");
    } finally {
      openingPickerRef.current = false;
      setOpeningPicker(false);
    }
  }, [pickerReady, pickerApiKey, pickerAppId, prefix, submit]);

  if (isProEnabled && showGenerate) {
    return <GenerateNarrativeModal meetingId={meetingId} meetingDate={meetingDate} onClose={onClose} />;
  }

  const formattedTargetDate = formatMinutesDate(targetDate);
  const busy = uploading || checking;

  return (
    <>
    <Dialog open={true} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-lg p-0">
        {/* Header */}
        <div className="px-6 pt-6 pb-4 flex items-start justify-between" style={{ borderBottom: "1px solid var(--border-light)" }}>
          <div>
            <DialogTitle
              className="font-semibold tracking-tight"
              style={{ fontFamily: "var(--font-display)", fontSize: "1.25rem", color: "var(--primary-900)" }}
            >
              {view === "upload" ? "Upload approved minutes" : "Meeting Minutes"}
            </DialogTitle>
            <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem", marginTop: "0.125rem" }}>
              {targetTitle} &middot; {formattedTargetDate}
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 transition-colors hover:bg-[var(--surface)]"
            style={{ color: "var(--text-light)" }}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="p-6">
          <AnimatePresence mode="wait">
            {/* ── Option cards ── */}
            {view === "options" && (
              <motion.div key="options" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className={`grid ${isProEnabled ? "grid-cols-2" : "grid-cols-1"} gap-4`}>
                {isProEnabled && (
                  <button
                    onClick={() => setShowGenerate(true)}
                    className="flex flex-col items-center text-center gap-3 p-5 rounded-xl border-2 transition-all duration-150 hover:shadow-md"
                    style={{ border: "2px solid var(--border-light)", background: "var(--surface-warm)" }}
                    onMouseEnter={(e) => (e.currentTarget.style.borderColor = "var(--primary-400)")}
                    onMouseLeave={(e) => (e.currentTarget.style.borderColor = "var(--border-light)")}
                  >
                    <div className="w-12 h-12 rounded-full flex items-center justify-center" style={{ background: "var(--primary-100)" }}>
                      <svg className="w-6 h-6" style={{ color: "var(--primary-700)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
                      </svg>
                    </div>
                    <div>
                      <div className="font-semibold" style={{ color: "var(--primary-900)", fontSize: "0.9375rem" }}>Generate AI Minute Maker</div>
                      <div className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.8125rem", lineHeight: "1.4" }}>
                        Draft minutes from a recording or transcript
                      </div>
                    </div>
                  </button>
                )}

                <button
                  onClick={() => setView("upload")}
                  className="flex flex-col items-center text-center gap-3 p-5 rounded-xl border-2 transition-all duration-150 hover:shadow-md"
                  style={{ border: "2px solid var(--border-light)", background: "var(--surface-warm)" }}
                  onMouseEnter={(e) => (e.currentTarget.style.borderColor = "var(--primary-400)")}
                  onMouseLeave={(e) => (e.currentTarget.style.borderColor = "var(--border-light)")}
                >
                  <div className="w-12 h-12 rounded-full flex items-center justify-center" style={{ background: "var(--accent-100)" }}>
                    <svg className="w-6 h-6" style={{ color: "var(--accent-600)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
                    </svg>
                  </div>
                  <div>
                    <div className="font-semibold" style={{ color: "var(--primary-900)", fontSize: "0.9375rem" }}>Upload Minutes File</div>
                    <div className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.8125rem", lineHeight: "1.4" }}>
                      Upload a file or pick from Google Drive
                    </div>
                  </div>
                </button>
              </motion.div>
            )}

            {/* ── Step 1: which meeting do these minutes cover? ── */}
            {view === "upload" && step === "target" && !done && (
              <motion.div key="target" initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }}>
                <label
                  htmlFor="minutes-target-meeting"
                  className="block font-semibold"
                  style={{ color: "var(--primary-900)", fontSize: "0.9375rem" }}
                >
                  Which meeting are these minutes for?
                </label>
                <p className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.8125rem", lineHeight: "1.45" }}>
                  File minutes under the meeting they are a record of — not the meeting where the board approved them.
                </p>

                <div className="mt-3">
                  <Select value={targetMeetingId} onValueChange={setTargetMeetingId}>
                    <SelectTrigger id="minutes-target-meeting" className="font-medium w-full">
                      <SelectValue placeholder="Select a meeting…" />
                    </SelectTrigger>
                    <SelectContent>
                      {meetingOptions.map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {formatMinutesDate(m.date)} — {m.title}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {filingElsewhere && (
                  <p
                    className="mt-3 rounded-lg px-3 py-2"
                    style={{ background: "var(--accent-100)", color: "var(--text-secondary)", fontSize: "0.8125rem", lineHeight: "1.45" }}
                  >
                    These minutes will be filed under <strong>{formattedTargetDate}</strong>, not the meeting you have open.
                  </p>
                )}

                {dateCheckAvailable && (
                  <label
                    className="mt-4 flex items-start gap-2.5 cursor-pointer rounded-lg px-3 py-2.5"
                    style={{ background: "var(--surface-warm)", border: "1px solid var(--border-light)" }}
                  >
                    <input
                      type="checkbox"
                      checked={dateCheckOn}
                      onChange={(e) => setDateCheckOn(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="font-medium" style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
                        Quick AI review
                      </span>
                      <span className="block" style={{ color: "var(--text-muted)", fontSize: "0.8125rem", lineHeight: "1.4" }}>
                        Read the first page and warn me if it names a different meeting date. Adds a few seconds.
                      </span>
                    </span>
                  </label>
                )}

                <div className="mt-5 flex items-center gap-3">
                  <Button className="flex-1" onClick={() => setStep("file")}>
                    Continue
                  </Button>
                  {initialView !== "upload" && (
                    <Button variant="ghost" onClick={() => setView("options")}>
                      Back
                    </Button>
                  )}
                </div>
              </motion.div>
            )}

            {/* ── Step 2: choose the file ── */}
            {view === "upload" && step === "file" && !done && (
              <motion.div key="file" initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }}>
                {/* Standing reminder of what this file is being filed as */}
                <div
                  className="mb-4 flex items-center justify-between gap-3 rounded-lg px-3 py-2"
                  style={{ background: "var(--surface-warm)", border: "1px solid var(--border-light)" }}
                >
                  <span style={{ color: "var(--text-secondary)", fontSize: "0.8125rem" }}>
                    Minutes for <strong>{formattedTargetDate}</strong>
                    {dateCheckAvailable && dateCheckOn ? " · AI review on" : ""}
                  </span>
                  {!busy && (
                    <button
                      onClick={() => { setStep("target"); setReview(null); }}
                      className="transition-opacity hover:opacity-70"
                      style={{ color: "var(--primary-600)", fontSize: "0.8125rem" }}
                    >
                      Change
                    </button>
                  )}
                </div>

                {existing && (
                  <p
                    className="mb-4 rounded-lg px-3 py-2"
                    style={{ background: "var(--warning-bg)", border: "1px solid var(--border-light)", color: "var(--warning)", fontSize: "0.8125rem", lineHeight: "1.45" }}
                  >
                    <strong>This replaces the approved minutes on file</strong>
                    {formatExportedAt(existing.createdAt) ? ` (filed ${formatExportedAt(existing.createdAt)})` : ""}
                    . A meeting keeps one approved copy — the old one goes to the trash.
                  </p>
                )}

                {/* Drag/drop zone */}
                <div
                  onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={handleDrop}
                  onClick={() => !busy && fileInputRef.current?.click()}
                  className="rounded-xl flex flex-col items-center justify-center gap-3 cursor-pointer transition-all"
                  style={{
                    border: `2px dashed ${dragging ? "var(--primary-400)" : "var(--border)"}`,
                    background: dragging ? "var(--primary-50)" : "var(--surface-warm)",
                    padding: "2.5rem 1.5rem",
                    minHeight: "160px",
                    opacity: busy ? 0.6 : 1,
                    pointerEvents: busy ? "none" : "auto",
                  }}
                >
                  <svg className="w-8 h-8" style={{ color: "var(--text-light)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
                  </svg>
                  <div className="text-center">
                    <p className="font-medium" style={{ color: "var(--text-secondary)", fontSize: "0.9375rem" }}>
                      Drop a file here, or <span style={{ color: "var(--primary-600)" }}>click to browse</span>
                    </p>
                    <p className="mt-1" style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}>
                      PDF, Word, or any document format
                    </p>
                  </div>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  accept=".pdf,.doc,.docx,.txt,.rtf"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    // Reset so re-picking the same file after "Upload anyway"
                    // still fires a change event.
                    e.target.value = "";
                    if (f) submit({ kind: "file", file: f });
                  }}
                />

                {/* AI review in progress */}
                {checking && (
                  <p className="mt-4 text-center" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
                    Reading the first page…
                  </p>
                )}

                {/* The check passed — say so, then get on with the upload */}
                {review?.verdict === "match" && (
                  <p className="mt-4 text-center" style={{ color: "var(--success)", fontSize: "0.875rem" }}>
                    First page reads {formatMinutesDate(review.detectedDate)} — matches this meeting.
                  </p>
                )}

                {/* Upload progress */}
                {uploading && (
                  <div className="mt-4">
                    <div className="flex justify-between mb-1.5" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>
                      <span>{fileWritesTo === "hosted" ? "Uploading…" : "Uploading to Google Drive…"}</span>
                      <span>{progress}%</span>
                    </div>
                    <div className="rounded-full overflow-hidden" style={{ height: "6px", background: "var(--border-light)" }}>
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{ width: `${progress}%`, background: "var(--primary-600)" }}
                      />
                    </div>
                  </div>
                )}

                {/* Drive picker */}
                {!busy && fileWritesTo !== "hosted" && (
                  <div className="mt-4 flex items-center gap-3">
                    <div className="flex-1 h-px" style={{ background: "var(--border-light)" }} />
                    <span style={{ color: "var(--text-light)", fontSize: "0.8125rem" }}>or</span>
                    <div className="flex-1 h-px" style={{ background: "var(--border-light)" }} />
                  </div>
                )}
                {!busy && fileWritesTo !== "hosted" && (
                  <button
                    onClick={openDrivePicker}
                    disabled={!pickerReady || openingPicker}
                    className="mt-3 w-full flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-lg font-medium transition-all hover:shadow-sm disabled:opacity-40"
                    style={{
                      background: "var(--surface)",
                      color: "var(--text-secondary)",
                      border: "1px solid var(--border)",
                      fontSize: "0.875rem",
                    }}
                  >
                    {openingPicker ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden /> : <GoogleDriveIcon className="w-5 h-5" />}
                    {openingPicker ? "Opening Google Drive…" : "Pick from Google Drive"}
                  </button>
                )}

                {error && (
                  <p className="mt-3 text-center" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>{error}</p>
                )}
              </motion.div>
            )}

            {/* ── Step 3: the review found something ── */}
            {view === "upload" && step === "review" && review && !done && (
              <motion.div key="review" initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }}>
                <div
                  className="rounded-xl p-4"
                  style={{
                    background: review.verdict === "mismatch" ? "var(--danger-bg)" : "var(--surface-warm)",
                    border: `1px solid ${review.verdict === "mismatch" ? "var(--danger)" : "var(--border-light)"}`,
                  }}
                >
                  <p
                    className="font-semibold"
                    style={{
                      color: review.verdict === "mismatch" ? "var(--danger)" : "var(--primary-900)",
                      fontSize: "0.9375rem",
                    }}
                  >
                    {review.verdict === "mismatch"
                      ? "This looks like a different meeting"
                      : "The date couldn't be confirmed"}
                  </p>

                  {review.verdict === "mismatch" ? (
                    <div className="mt-2" style={{ color: "var(--text-secondary)", fontSize: "0.875rem", lineHeight: "1.5" }}>
                      <p>
                        The first page names <strong>{formatMinutesDate(review.detectedDate)}</strong>, but you are
                        filing these under <strong>{formattedTargetDate}</strong>.
                      </p>
                      {review.approvalDate && (
                        <p className="mt-1.5" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
                          It also shows an approval date of {formatMinutesDate(review.approvalDate)} — minutes are
                          filed under the meeting they cover, not the meeting that approved them.
                        </p>
                      )}
                      {review.quote && (
                        <p
                          className="mt-2 rounded px-2.5 py-1.5"
                          style={{ background: "var(--surface)", color: "var(--text-muted)", fontSize: "0.8125rem", fontStyle: "italic" }}
                        >
                          &ldquo;{review.quote}&rdquo;
                        </p>
                      )}
                      {review.confidence === "low" && (
                        <p className="mt-1.5" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
                          The review wasn&apos;t confident about this reading — check the document yourself.
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="mt-2" style={{ color: "var(--text-secondary)", fontSize: "0.875rem", lineHeight: "1.5" }}>
                      {review.note ?? "Nothing on the first page could be compared to this meeting's date."}
                    </p>
                  )}
                </div>

                {error && (
                  <p className="mt-3 text-center" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>{error}</p>
                )}

                <div className="mt-5 flex flex-col gap-2">
                  <Button
                    onClick={() => { setReview(null); setStep("target"); }}
                    disabled={uploading}
                  >
                    Pick a different meeting
                  </Button>
                  <Button loading={uploading}
                    variant="outline"
                    onClick={() => { if (pending) void doUpload(pending); }}
                    disabled={!pending}
                  >
                    {uploading ? "Uploading…" : `Upload anyway to ${formattedTargetDate}`}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => { setReview(null); setPending(null); setStep("file"); }}
                    disabled={uploading}
                  >
                    Choose a different file
                  </Button>
                </div>
              </motion.div>
            )}

            {/* ── Success ── */}
            {view === "upload" && done && (
              <motion.div key="done" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                <div className="flex flex-col items-center text-center py-4 gap-4">
                  <div className="w-14 h-14 rounded-full flex items-center justify-center" style={{ background: "var(--success-bg)" }}>
                    <svg className="w-7 h-7" style={{ color: "var(--success)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  </div>
                  <div>
                    <p className="font-semibold" style={{ color: "var(--primary-900)", fontSize: "1rem" }}>Minutes uploaded successfully</p>
                    <p className="mt-1" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
                      Saved as <strong>APPROVED MINUTES {targetDate}</strong> in the {formattedTargetDate} meeting&apos;s
                      Records folder.
                    </p>
                  </div>
                  <div className="flex gap-3">
                    <button
                      onClick={onClose}
                      className="px-4 py-2 rounded-lg font-medium transition-all"
                      style={{ background: "var(--surface)", color: "var(--text-secondary)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
                    >
                      Close
                    </button>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </DialogContent>
    </Dialog>
    <ConnectDriveDialog open={needsDriveAccess} onOpenChange={setNeedsDriveAccess} prefix={prefix} />
    </>
  );
}
