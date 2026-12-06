"use client";

/**
 * Root-folder chooser for the settings pages.
 *
 * The folder picked here BECOMES the root folder. That sounds obvious and was
 * not always true: this flow used to read a pick as "where to create a folder"
 * and always made a new one inside it, so an admin who picked their Agendas
 * folder got Agendas/Agendas. Whatever is selected is now simply used, and
 * DriveFolderSetupModal shares it with the service account, saves it, and
 * proves the service account can write to it.
 *
 * The manual field is the same destination by a different route: it names a
 * folder by id, for admins who signed in by magic link (no Google account, so
 * no Drive token) and for deployments with no Picker keys configured.
 *
 * Neither path updates `value` right away. Both open the setup modal, and
 * `value` only moves once its save step actually succeeds (via `onSaved`),
 * so a folder that turned out to need sharing first never lands in the
 * caller's state looking configured, and can't get swept into an unrelated
 * batch save (the whole-page autosave on the multi-tenant Settings page,
 * for one) and 400 it.
 */

import { useCallback, useEffect, useState } from "react";
import ConfirmDialog from "@/components/confirm-dialog";
import DriveFolderSetupModal, { type SetupTarget } from "@/components/drive-folder-setup-modal";
import GoogleDriveIcon from "@/components/google-drive-icon";
import { Input } from "@/components/ui/input";
import { useDrivePicker } from "@/components/use-drive-picker";
import { extractDriveFolderId } from "@/lib/google/drive-folder-id";
import { Loader2 } from "lucide-react";

/**
 * Typed to confirm disconnecting. Long and specific on purpose: this is the
 * one control that changes where a district's files go, and the card it sits
 * on is otherwise all safe, reversible actions (Open, Test connection,
 * Change), so a misclick has to be caught by something more than a button.
 * Compared case-insensitively, like the delete-meeting phrase.
 */
const DISCONNECT_PHRASE = "Disconnect my Google Drive";

interface ResolvedFolder {
  id: string;
  name: string | null;
  inSharedDrive: boolean | null;
}

interface Props {
  /** Current, actually-saved folder id (may be empty). */
  value: string;
  onChange: (folderId: string) => void;
  /** Fired once a pick or manual entry is confirmed saved. */
  onSaved?: (folderId: string) => void;
  tenantSlug: string | null;
}

export default function DriveFolderPicker({ value, onChange, onSaved, tenantSlug }: Props) {
  const prefix = tenantSlug ? `/${tenantSlug}` : "";

  const [manualRevealed, setManualRevealed] = useState(false);
  const [manualDraft, setManualDraft] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const [resolved, setResolved] = useState<ResolvedFolder | null>(null);
  const [modalTarget, setModalTarget] = useState<SetupTarget | null>(null);
  const [clearing, setClearing] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnectText, setDisconnectText] = useState("");

  // Every picker failure ends in the same place: the manual field, which is
  // the only other way to name a folder.
  const handlePickerError = useCallback((message: string) => {
    setError(message);
    setManualRevealed(true);
  }, []);
  const picker = useDrivePicker({
    prefix,
    onPicked: useCallback((target: SetupTarget) => {
      setError(null);
      setModalTarget(target);
    }, []),
    onError: handlePickerError,
  });

  // Keeps the manual field in step with a successful save from either route
  // (a Picker selection, or this field's own commit) without clobbering
  // whatever the admin is mid-typing — `value` only ever changes once a save
  // has actually landed.
  useEffect(() => {
    setManualDraft(value);
  }, [value]);

  // Name for the id that's already stored, so a returning admin sees the folder
  // they chose rather than an opaque string.
  useEffect(() => {
    let alive = true;
    fetch(`${prefix}/api/admin/drive/root-folder`)
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (alive && body?.folder) setResolved(body.folder as ResolvedFolder);
      })
      .catch(() => {
        // Label only — leave the raw id showing.
      });
    return () => {
      alive = false;
    };
  }, [prefix]);

  const handleSaved = (folderId: string, name: string | null) => {
    onChange(folderId);
    onSaved?.(folderId);
    setResolved({ id: folderId, name, inSharedDrive: null });
  };

  /**
   * Persist "no root folder", which is what disconnecting Drive IS.
   *
   * Clearing needs no Drive round trip to verify — there is no folder to
   * reach — so this just writes the empty value. PUT /api/settings does the
   * rest: storing an empty `driveRootFolderId` over a stored one also points
   * `fileWritesTo` back at hosted storage, because writes cannot keep aiming
   * at a Drive the district is no longer configured for.
   *
   * Note what it does NOT do: move anything. Files already in Drive stay in
   * Drive and stay readable — reads follow each row's own `fileRef`, not the
   * current mode — so bringing them across is the separate, deliberate action
   * in FileStoragePanel, and works before or after this.
   *
   * Returns success so the caller can decide what to close.
   */
  const clearFolder = async (): Promise<boolean> => {
    setClearing(true);
    setError(null);
    try {
      const res = await fetch(`${prefix}/api/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ driveRootFolderId: "" }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.error || `Could not clear the folder (HTTP ${res.status})`);
        return false;
      }
      onChange("");
      onSaved?.("");
      setResolved(null);
      setManualDraft("");
      return true;
    } catch {
      setError("Network error while clearing the folder. Try again.");
      return false;
    } finally {
      setClearing(false);
    }
  };

  const commitManual = async () => {
    const id = extractDriveFolderId(manualDraft);
    if (id === value) return;
    if (id === "") {
      // Emptying the field is a disconnect, and a blur is too easy to trigger
      // to be allowed to do one. Ask first, with the same typed confirmation
      // as the Disconnect button; cancelling puts the stored id back.
      setDisconnectOpen(true);
      return;
    }
    // A manually entered id names an EXISTING folder — verify it, don't try
    // to create inside it.
    setModalTarget({ folderId: id, folderName: null });
  };

  const confirmDisconnect = async () => {
    const ok = await clearFolder();
    if (ok) {
      setDisconnectOpen(false);
      setDisconnectText("");
    }
  };

  // Derived, not stored: with no Picker keys the manual field is the ONLY
  // route, so it is not a disclosure to open — it is the whole control.
  const canPick = picker.configured !== false;
  const showManual = !canPick || manualRevealed;
  const folderName = resolved && resolved.id === value ? resolved.name : null;
  const notInSharedDrive =
    !!value && resolved?.id === value && resolved.inSharedDrive === false;

  return (
    <div>
      {error && (
        <p className="mb-3" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>
          {error}
        </p>
      )}

      {value ? (
        <div
          className="rounded-lg p-4 flex items-center gap-3"
          style={{ border: "1px solid var(--border)", background: "var(--surface)" }}
        >
          <GoogleDriveIcon className="w-6 h-6 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold truncate" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
              {folderName ?? "Selected folder"}
            </p>
            <p className="font-mono truncate" style={{ color: "var(--text-light)", fontSize: "0.75rem" }}>
              {value}
            </p>
          </div>
          <a
            href={`https://drive.google.com/drive/folders/${value}`}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0"
            style={{ color: "var(--primary-600)", fontSize: "0.8125rem" }}
          >
            Open →
          </a>
          <button
            type="button"
            // recheck: the folder is already connected and already shared, so
            // this is the write test alone. Re-running the share would fail on
            // the very test file an earlier run left in it.
            onClick={() => setModalTarget({ folderId: value, folderName, recheck: true })}
            className="shrink-0 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors"
            style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--text-muted)" }}
          >
            Test connection
          </button>
          {canPick && (
            <button
              type="button"
              onClick={picker.open}
              disabled={!picker.ready || picker.opening}
              className="shrink-0 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-60"
              style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--text-muted)" }}
            >
              {picker.opening && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
              {picker.opening ? "Opening…" : picker.ready ? "Change" : "Loading…"}
            </button>
          )}
          {/* The only disconnect affordance in the normal flow. Clearing the
              folder was previously possible only through the manual field,
              which is hidden unless the Picker ERRORS (see showManual) — so a
              district whose Picker worked had no way to disconnect at all. */}
          <button
            type="button"
            onClick={() => setDisconnectOpen(true)}
            disabled={clearing}
            className="shrink-0 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-60"
            style={{ border: "1px solid var(--border)", background: "var(--card)", color: "var(--danger)" }}
          >
            {clearing && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
            {clearing ? "Disconnecting…" : "Disconnect"}
          </button>
        </div>
      ) : (
        canPick && (
          <button
            type="button"
            onClick={picker.open}
            disabled={!picker.ready || picker.opening}
            className="w-full flex items-center justify-center gap-3 rounded-xl px-6 py-6 font-semibold transition-all hover:opacity-90 disabled:opacity-50"
            style={{
              border: "2px dashed var(--border)",
              background: "var(--surface)",
              color: "var(--primary-900)",
              fontSize: "0.875rem",
            }}
          >
            {picker.opening ? <Loader2 className="w-6 h-6 animate-spin" aria-hidden /> : <GoogleDriveIcon className="w-6 h-6" />}
            {picker.opening ? "Opening Google Drive…" : picker.ready ? "Choose folder in Google Drive" : "Loading Drive…"}
          </button>
        )
      )}

      {notInSharedDrive && (
        <p className="mt-2" style={{ color: "var(--danger)", fontSize: "0.8125rem" }}>
          This folder is not inside a Shared Drive. Uploads will fail — the service account has no
          storage of its own. Move it into a Shared Drive and choose it again.
        </p>
      )}

      {showManual && (
        <div className={canPick ? "mt-4 pt-4" : "mt-1"} style={canPick ? { borderTop: "1px solid var(--border-light)" } : undefined}>
          <label
            className="block font-medium mb-1.5"
            style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}
          >
            Folder ID or Drive URL
          </label>
          <input
            type="text"
            value={manualDraft}
            onChange={(e) => setManualDraft(e.target.value)}
            onBlur={commitManual}
            disabled={clearing}
            placeholder="https://drive.google.com/drive/folders/..."
            className="w-full rounded-lg px-4 py-3 transition-colors disabled:opacity-60"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "1rem" }}
          />
        </div>
      )}

      {modalTarget && (
        <DriveFolderSetupModal
          open
          target={modalTarget}
          tenantSlug={tenantSlug}
          onSaved={handleSaved}
          onClose={() => setModalTarget(null)}
        />
      )}

      <ConfirmDialog
        open={disconnectOpen}
        onCancel={() => {
          setDisconnectOpen(false);
          setDisconnectText("");
          // A cancelled blur-triggered disconnect leaves the field emptied.
          setManualDraft(value);
        }}
        tone="destructive"
        title="Disconnect Google Drive?"
        description={
          <>
            New agenda attachments and approved minutes will go to private hosted storage
            instead. Files already in your Drive stay there and stay readable — nothing is
            moved or deleted. To bring them into hosted storage, use{" "}
            <strong>Copy Google Drive files to hosted storage</strong> below; that works
            before or after disconnecting.
          </>
        }
        confirmTone="destructive"
        confirmLabel={clearing ? "Disconnecting…" : "Disconnect"}
        confirmDisabled={
          disconnectText.trim().toLowerCase() !== DISCONNECT_PHRASE.toLowerCase() || clearing
        }
        onConfirm={confirmDisconnect}
      >
        <p className="text-sm text-text-secondary">
          Type <strong className="text-destructive">{DISCONNECT_PHRASE}</strong> to confirm:
        </p>
        <Input
          value={disconnectText}
          onChange={(e) => setDisconnectText(e.target.value)}
          placeholder={DISCONNECT_PHRASE}
          autoFocus
        />
        {error && <p className="text-sm text-destructive">{error}</p>}
      </ConfirmDialog>
    </div>
  );
}
