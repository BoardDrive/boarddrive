"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRole } from "@/lib/role-context";
import { createApi } from "@/lib/api-client";
import { canManagePolicies } from "@/lib/permissions";
import { MAX_UPLOAD_BYTES } from "@/lib/constants";
import { HelpTooltip } from "@/components/help-tooltip";
import UploadProgressModal from "@/components/upload-progress-modal";
import {
  formatFileSize,
  IN_FLIGHT_STATUSES,
  POLICY_DOCUMENT_ROLES,
  POLICY_DOCUMENT_ROLE_HINTS,
  POLICY_DOCUMENT_ROLE_LABELS,
  type PolicyDocument,
  type PolicyDocumentRole,
} from "@/lib/policies/types";
import { uploadHostedPolicy } from "@/lib/storage/client-upload";
import { usePublicConfig } from "@/lib/public-config";
import { FadeIn } from "@/components/fade-in";
import { ProBadge } from "@/components/pro-badge";
import SettingsPanelLoading, { useLoadingGate } from "@/components/settings-panel-loading";
import { Loader2 } from "lucide-react";

const POLL_MS = 4000;

function apiErrorMessage(res: Response, text: string, fallback: string): string {
  try {
    const data = JSON.parse(text) as { error?: string };
    if (typeof data?.error === "string" && data.error.length > 0) return data.error;
  } catch {
    // Response was not JSON — fall through.
  }
  const snippet = text.trim();
  if (snippet && !snippet.startsWith("<")) return snippet.slice(0, 200);
  return `${fallback} (HTTP ${res.status})`;
}

/** Page frame shared by the real page and its permission/plan fallbacks, so the
 *  heading doesn't jump around between states. */
function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 pt-6 md:pt-3 pb-6 md:pb-10">
      <FadeIn y={-8} className="mb-8">
        <h1
          className="font-semibold tracking-tight mt-1 heading-accent"
          style={{
            fontFamily: "var(--font-display)",
            color: "var(--primary-900)",
            fontSize: "clamp(1.75rem, 5vw, 2.25rem)",
          }}
        >
          <span className="inline-flex items-center gap-2.5">
            Library
            <ProBadge />
          </span>
        </h1>
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
          Upload the board policy manuals your district can search and ask questions about.
        </p>
      </FadeIn>
      {children}
    </div>
  );
}

/**
 * The district's master switch for the Library, at the top of the page it
 * controls. Off is the shipped default: indexing a manual spends embedding
 * budget, so a district opts in deliberately rather than discovering the bill.
 *
 * Saving is immediate — there is no page-level Save button here, matching the
 * tool switches in Admin → Meeting.
 */
function LibraryToggle({
  on,
  saving,
  onChange,
}: {
  on: boolean;
  saving: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-4">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label="Enable the policy Library for this district"
        disabled={saving}
        onClick={() => onChange(!on)}
        className="relative shrink-0 flex items-center rounded-full transition-colors mt-0.5"
        style={{
          background: on ? "#16a34a" : "var(--border)",
          width: "2.75rem",
          height: "1.5rem",
          padding: "0 0.1875rem",
          cursor: saving ? "wait" : "pointer",
          opacity: saving ? 0.6 : 1,
        }}
      >
        <span
          className="absolute w-[1.125rem] h-[1.125rem] rounded-full bg-white shadow transition-all"
          style={{ left: on ? "calc(100% - 1.3125rem)" : "0.1875rem" }}
        />
      </button>
      <div>
        <span
          className="flex items-center gap-1.5"
          style={{ fontSize: "0.9375rem", color: "var(--text)" }}
        >
          {on ? "Library is on" : "Library is off"}
          <HelpTooltip text="Turns the Library on for everyone in the district: the sidebar entry, the question page, and the upload and indexing endpoints. Turning it off leaves uploaded documents and their indexes untouched — turn it back on and everything is where you left it." />
        </span>
        <p className="mt-0.5" style={{ fontSize: "0.8125rem", color: "var(--text-light)" }}>
          {on
            ? "Members can search your policy manuals and ask questions about them."
            : "Turn this on to upload policy manuals and let members ask questions about them."}
        </p>
      </div>
    </div>
  );
}

function StatusPill({ doc }: { doc: PolicyDocument }) {
  const style =
    doc.status === "READY"
      ? { background: "var(--success-bg)", color: "var(--success)" }
      : doc.status === "ERROR"
        ? { background: "#fef2f2", color: "var(--danger)" }
        : { background: "var(--surface)", color: "var(--text-muted)" };

  const label =
    doc.status === "READY"
      ? `${doc.chunkCount.toLocaleString()} passages${doc.totalPages ? ` · ${doc.totalPages} pages` : ""}`
      : doc.status === "ERROR"
        ? "Failed"
        : doc.status === "PENDING"
          ? "Queued"
          : "Indexing…";

  return (
    <span
      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-medium shrink-0"
      style={{ ...style, fontSize: "0.8125rem" }}
    >
      {label}
    </span>
  );
}

export default function PolicyDocumentsSettingsPage() {
  const { role, tenantSlug, isProEnabled } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const canManage = canManagePolicies({ id: "", role });

  const api = useMemo(() => createApi(tenantSlug), [tenantSlug]);
  const publicConfig = usePublicConfig(prefix);
  const tenantId =
    typeof publicConfig?.tenantId === "string" ? publicConfig.tenantId : null;
  // Library manuals are always hosted, so a deployment with no Blob store
  // cannot accept one. Say so on the button rather than letting an admin pick a
  // 40 MB file and fail at the token step.
  const storageReady = publicConfig?.hostedStorageConfigured !== false;

  const [documents, setDocuments] = useState<PolicyDocument[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyDocId, setBusyDocId] = useState<string | null>(null);
  // Set only while a Remove runs, so just that button spins (busyDocId also
  // covers Save / Reindex / role changes on the same row).
  const [removingId, setRemovingId] = useState<string | null>(null);
  /** Document whose title is being edited inline, and the in-progress value. */
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  // null until the setting has loaded — rendering a switch before then would
  // show "off" to a district that has it on and invite a stray click.
  const [libraryOn, setLibraryOn] = useState<boolean | null>(null);
  // The panel has two independent reads — the district's Library switch and the
  // document list — and used to paint a loading line for each, in place, under a
  // header that was already up. One gate over both makes it one wait.
  const { pending: loadPending, visible: loaderVisible } = useLoadingGate(loaded && libraryOn !== null);
  const [togglingLibrary, setTogglingLibrary] = useState(false);
  // `libraryEnabled` has requiresAi: true, so the district's master AI switch
  // overrides it. Without surfacing that, an admin turns the Library on here
  // and nothing appears anywhere, with no explanation.
  const [aiOff, setAiOff] = useState(false);
  const [uploadState, setUploadState] = useState<{
    open: boolean;
    fileName?: string;
    progress: number;
    done: boolean;
  }>({ open: false, progress: 0, done: false });

  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadDocuments = useCallback(async () => {
    try {
      const docsRes = await fetch(`${prefix}/api/policies/documents`);
      if (docsRes.ok) {
        const data = await docsRes.json();
        setDocuments(data.documents ?? []);
      }
    } catch {
      // A failed refresh leaves the previous list on screen.
    } finally {
      setLoaded(true);
    }
  }, [prefix]);

  // The switch itself, read from the district's settings. Separate from the
  // document list because it has to load even when the Library is off — that
  // is exactly the state where an admin comes here to turn it on.
  useEffect(() => {
    if (!canManage || !isProEnabled) return;
    let cancelled = false;
    api.settings
      .get()
      .then((data) => {
        if (cancelled) return;
        setLibraryOn(data.libraryEnabled === "true");
        // Unset means on, matching how aiEnabled is read elsewhere.
        setAiOff(data.aiEnabled === "false");
      })
      .catch((err) => {
        console.error("[settings/policies] settings load failed:", err);
        // Fail closed: assume off rather than offering an upload button whose
        // endpoint will 403.
        if (!cancelled) setLibraryOn(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, canManage, isProEnabled]);

  useEffect(() => {
    // Every /api/policies route 403s while the Library is off, so don't ask.
    if (!canManage || !isProEnabled || libraryOn !== true) {
      setLoaded(true);
      return;
    }
    loadDocuments();
  }, [canManage, isProEnabled, libraryOn, loadDocuments]);

  // Poll only while something is actually indexing.
  useEffect(() => {
    if (libraryOn !== true) return;
    if (!documents.some((d) => IN_FLIGHT_STATUSES.includes(d.status))) return;
    const timer = setInterval(loadDocuments, POLL_MS);
    return () => clearInterval(timer);
  }, [documents, libraryOn, loadDocuments]);

  async function toggleLibrary(next: boolean) {
    setTogglingLibrary(true);
    setError(null);
    const previous = libraryOn;
    setLibraryOn(next); // optimistic — reverted below if the write fails
    try {
      await api.settings.update({ libraryEnabled: String(next) });
      if (next) await loadDocuments();
    } catch (err) {
      console.error("[settings/policies] settings save failed:", err);
      setLibraryOn(previous);
      setError("Couldn't save that. Check your connection and try again.");
    } finally {
      setTogglingLibrary(false);
    }
  }

  /**
   * Two-step upload: PUT the bytes straight to hosted storage with a presigned,
   * single-pathname delegation (so the file never passes through a serverless
   * request body, which caps at ~4.5 MB), then register the key for indexing.
   */
  async function uploadFile(file: File) {
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(
        `"${file.name}" is larger than the ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB limit.`
      );
      return;
    }
    if (file.type !== "application/pdf") {
      setError("Policy documents must be PDFs.");
      return;
    }
    if (!tenantId) {
      setError("Still loading this district's settings. Try again in a moment.");
      return;
    }

    setError(null);
    setUploadState({ open: true, fileName: file.name, progress: 0, done: false });

    try {
      const uploaded = await uploadHostedPolicy({
        file,
        handleUploadUrl: `${prefix}/api/storage/upload-token`,
        onProgress: (pct) =>
          setUploadState((s) => ({ ...s, progress: Math.round(pct) })),
      });

      const registerRes = await fetch(`${prefix}/api/policies/documents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storageKey: uploaded.pathname,
          fileName: file.name,
        }),
      });
      const registerText = await registerRes.text();
      if (!registerRes.ok) {
        throw new Error(
          apiErrorMessage(registerRes, registerText, "Could not add the document.")
        );
      }

      setUploadState((s) => ({ ...s, progress: 100, done: true }));
      await loadDocuments();
      setTimeout(() => setUploadState({ open: false, progress: 0, done: false }), 900);
    } catch (err) {
      setUploadState({ open: false, progress: 0, done: false });
      setError(err instanceof Error ? err.message : "Upload failed. Please try again.");
    }
  }

  async function reindex(doc: PolicyDocument) {
    setBusyDocId(doc.id);
    setError(null);
    try {
      const res = await fetch(`${prefix}/api/policies/documents/${doc.id}/reindex`, {
        method: "POST",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? "Could not start reindexing.");
        return;
      }
      await loadDocuments();
    } finally {
      setBusyDocId(null);
    }
  }

  /**
   * Rename edits the display title only — the Drive file name and everything
   * already indexed are untouched, so there is no reindex to trigger. The title
   * is what shows on citation chips, which is the reason to change it.
   */
  function startRename(doc: PolicyDocument) {
    setError(null);
    setRenamingId(doc.id);
    setRenameValue(doc.title);
  }

  function cancelRename() {
    setRenamingId(null);
    setRenameValue("");
  }

  async function saveRename(doc: PolicyDocument) {
    const title = renameValue.trim();
    if (!title) {
      setError("A document needs a title.");
      return;
    }
    if (title === doc.title) {
      cancelRename();
      return;
    }

    setBusyDocId(doc.id);
    setError(null);
    try {
      const res = await fetch(`${prefix}/api/policies/documents/${doc.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? "Could not rename that document.");
        return;
      }
      cancelRename();
      await loadDocuments();
    } catch (err) {
      console.error("[settings/policies] rename failed:", err);
      setError("Could not rename that document.");
    } finally {
      setBusyDocId(null);
    }
  }

  /**
   * Assigns (or clears) the role this document plays for a targeted review.
   * At most one document may hold a role — the PATCH route clears whoever
   * held it before assigning a new one, so this needs no confirm step; and
   * clearing one only stops a future review from reading the file, it does
   * not touch the file or its index.
   */
  async function setDocumentRole(doc: PolicyDocument, role: PolicyDocumentRole | null) {
    setBusyDocId(doc.id);
    setError(null);
    try {
      const res = await fetch(`${prefix}/api/policies/documents/${doc.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? "Could not update that document.");
        return;
      }
      await loadDocuments();
    } catch (err) {
      console.error("[settings/policies] document role change failed:", err);
      setError("Could not update that document.");
    } finally {
      setBusyDocId(null);
    }
  }

  async function removeDocument(doc: PolicyDocument) {
    if (
      !window.confirm(
        `Remove "${doc.title}" from the library? This deletes the stored file and everything indexed from it.`
      )
    ) {
      return;
    }
    setBusyDocId(doc.id);
    setRemovingId(doc.id);
    setError(null);
    try {
      const res = await fetch(`${prefix}/api/policies/documents/${doc.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error ?? "Could not remove that document.");
        return;
      }
      await loadDocuments();
    } catch (err) {
      console.error("[settings/policies] remove failed:", err);
      setError("Could not remove that document.");
    } finally {
      setBusyDocId(null);
      setRemovingId(null);
    }
  }

  // Managing the policy library is a top-admin action, matching the API's
  // requirePolicyAdmin. Everyone else can still search it from /policies.
  if (!canManage) {
    return (
      <PageShell>
        <div
          className="rounded-xl p-6"
          style={{ background: "var(--surface-warm)", border: "1px solid var(--border-light)" }}
        >
          <p style={{ color: "var(--text)", fontSize: "1rem", marginBottom: "0.75rem" }}>
            Library documents are managed by a district superuser.
          </p>
          <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            You can still search every uploaded policy from Library.
          </p>
        </div>
      </PageShell>
    );
  }

  if (!isProEnabled) {
    return (
      <PageShell>
        <div
          className="rounded-xl p-6"
          style={{ background: "var(--surface-warm)", border: "1px solid var(--border-light)" }}
        >
          <p style={{ color: "var(--text)", fontSize: "1rem", marginBottom: "0.75rem" }}>
            Library is part of the paid plan.
          </p>
          <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            Contact your BoardDrive administrator to enable it for your district.
          </p>
        </div>
      </PageShell>
    );
  }

  if (loadPending) {
    return (
      <PageShell>
        <SettingsPanelLoading visible={loaderVisible} label="Loading Library" />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) uploadFile(file);
          e.target.value = "";
        }}
      />

      <FadeIn
        className="rounded-xl p-6 mb-6"
        style={{
          background: "var(--card)",
          border: "1px solid var(--border-light)",
          boxShadow: "var(--shadow-sm)",
        }}>
        {/* The gate above has already waited for this; the guard is what
            narrows the type. */}
        {libraryOn !== null && (
          <LibraryToggle on={libraryOn} saving={togglingLibrary} onChange={toggleLibrary} />
        )}
        {libraryOn === true && aiOff && (
          <div
            className="rounded-lg px-4 py-3 mt-4"
            style={{
              background: "var(--surface-warm)",
              border: "1px solid var(--border-light)",
              color: "var(--text-muted)",
              fontSize: "0.875rem",
            }}
          >
            The Library is on here, but this district&rsquo;s master AI switch is off, so it
            stays hidden and its endpoints keep returning 403. Turn AI on in Settings →
            Meeting to finish enabling it.
          </div>
        )}
        {libraryOn === false && error && (
          <div
            role="alert"
            className="rounded-lg px-4 py-3 mt-4"
            style={{ background: "#fef2f2", color: "var(--danger)", fontSize: "0.9375rem" }}
          >
            {error}
          </div>
        )}
      </FadeIn>

      {libraryOn !== true ? null : (
      <FadeIn delay={0.08}
        className="rounded-xl p-6"
        style={{
          background: "var(--card)",
          border: "1px solid var(--border-light)",
          boxShadow: "var(--shadow-sm)",
        }}>
        <div className="flex items-center justify-between gap-4 mb-5">
          <h2
            className="font-semibold tracking-widest uppercase flex items-center gap-2"
            style={{ fontSize: "0.9375rem", color: "var(--text-light)" }}
          >
            Documents
            <HelpTooltip text="PDFs only. One file holding every policy or several files split by section both work — individual policies are detected inside each file when it is indexed." />
          </h2>
          <button
            type="button"
            disabled={!storageReady}
            title={
              storageReady
                ? undefined
                : "File storage is not configured on this deployment."
            }
            onClick={() => fileInputRef.current?.click()}
            className="px-3 py-1.5 rounded-lg text-sm font-medium transition-colors shrink-0"
            style={{
              border: "1px solid var(--primary-600)",
              background: "var(--primary-900)",
              color: "#fff",
              opacity: storageReady ? 1 : 0.5,
              cursor: storageReady ? undefined : "not-allowed",
            }}
          >
            Upload PDF
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg px-4 py-3 mb-4"
            style={{ background: "#fef2f2", color: "var(--danger)", fontSize: "0.9375rem" }}
          >
            {error}
          </div>
        )}

        {documents.length === 0 ? (
          <p style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
            No documents yet. Upload a PDF to make it searchable from Library.
          </p>
        ) : (
          <ul className="rounded-lg overflow-hidden" style={{ border: "1px solid var(--border-light)" }}>
            {documents.map((doc, i) => (
              <li
                key={doc.id}
                className="flex items-center gap-3 px-4 py-3"
                style={{
                  borderTop: i === 0 ? undefined : "1px solid var(--border-light)",
                  background: "var(--surface)",
                }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    {renamingId === doc.id ? (
                      <input
                        autoFocus
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveRename(doc);
                          if (e.key === "Escape") cancelRename();
                        }}
                        maxLength={500}
                        aria-label={`Title for ${doc.fileName}`}
                        className="min-w-0 flex-1 rounded-lg px-2 py-1"
                        style={{
                          border: "1px solid var(--primary-600)",
                          background: "var(--card)",
                          color: "var(--text)",
                          fontSize: "0.9375rem",
                        }}
                      />
                    ) : (
                      <span
                        className="font-medium truncate"
                        style={{ color: "var(--text)", fontSize: "0.9375rem" }}
                      >
                        {doc.title}
                      </span>
                    )}
                    <StatusPill doc={doc} />
                    {doc.role && (
                      <span
                        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-medium shrink-0"
                        style={{ background: "var(--primary-100)", color: "var(--primary-700)", fontSize: "0.8125rem" }}
                        title={POLICY_DOCUMENT_ROLE_HINTS[doc.role]}
                      >
                        {POLICY_DOCUMENT_ROLE_LABELS[doc.role]}
                      </span>
                    )}
                  </div>
                  <div className="truncate" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
                    {doc.fileName}
                    {doc.fileSize ? ` · ${formatFileSize(doc.fileSize)}` : ""}
                  </div>
                  {doc.status === "ERROR" && doc.errorMessage && (
                    <p className="mt-1" style={{ color: "var(--danger)", fontSize: "0.8125rem" }}>
                      {doc.errorMessage}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {renamingId === doc.id ? (
                    <>
                      <button
                        type="button"
                        onClick={() => saveRename(doc)}
                        disabled={busyDocId === doc.id}
                        className="px-2.5 py-1 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
                        style={{
                          border: "1px solid var(--primary-600)",
                          background: "var(--primary-900)",
                          color: "#fff",
                        }}
                      >
                        {busyDocId === doc.id && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                        {busyDocId === doc.id ? "Saving…" : "Save"}
                      </button>
                      <button
                        type="button"
                        onClick={cancelRename}
                        disabled={busyDocId === doc.id}
                        className="px-2.5 py-1 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
                        style={{
                          border: "1px solid var(--border)",
                          background: "var(--surface)",
                          color: "var(--text-muted)",
                        }}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => startRename(doc)}
                        disabled={busyDocId === doc.id}
                        className="px-2.5 py-1 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
                        style={{
                          border: "1px solid var(--border)",
                          background: "var(--surface)",
                          color: "var(--text-muted)",
                        }}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        onClick={() => reindex(doc)}
                        disabled={busyDocId === doc.id || doc.status === "PROCESSING"}
                        className="px-2.5 py-1 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
                        style={{
                          border: "1px solid var(--border)",
                          background: "var(--surface)",
                          color: "var(--text-muted)",
                        }}
                      >
                        {busyDocId === doc.id && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                        {busyDocId === doc.id ? "Working…" : "Reindex"}
                      </button>
                      {/* A select rather than a button per role: each targeted
                          review that grounds on a named document adds one, and
                          three or four of those would be a button row wider
                          than the document title it belongs to. */}
                      <select
                        value={doc.role ?? ""}
                        onChange={(e) =>
                          setDocumentRole(doc, (e.target.value || null) as PolicyDocumentRole | null)
                        }
                        disabled={busyDocId === doc.id || doc.status !== "READY"}
                        aria-label={`Targeted review role for ${doc.title}`}
                        title={
                          doc.status !== "READY"
                            ? "Only an indexed document can be given a role."
                            : doc.role
                              ? POLICY_DOCUMENT_ROLE_HINTS[doc.role]
                              : "Ground a targeted review on this document."
                        }
                        className="px-2.5 py-1 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
                        style={
                          doc.role
                            ? { border: "1px solid var(--primary-600)", background: "var(--primary-100)", color: "var(--primary-700)" }
                            : { border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text-muted)" }
                        }
                      >
                        <option value="">No review role</option>
                        {POLICY_DOCUMENT_ROLES.map((r) => (
                          <option key={r} value={r}>
                            {POLICY_DOCUMENT_ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => removeDocument(doc)}
                        disabled={busyDocId === doc.id}
                        className="px-2.5 py-1 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
                        style={{
                          border: "1px solid var(--border)",
                          background: "var(--surface)",
                          color: "var(--danger)",
                        }}
                      >
                        {removingId === doc.id && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
                        Remove
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </FadeIn>
      )}

      <UploadProgressModal
        open={uploadState.open}
        fileName={uploadState.fileName}
        progress={uploadState.progress}
        totalFiles={1}
        completedFiles={uploadState.done ? 1 : 0}
        done={uploadState.done}
      />
    </PageShell>
  );
}
