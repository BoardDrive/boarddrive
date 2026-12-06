"use client";

/**
 * Where this district's files live, and the action that moves the ones left
 * behind.
 *
 * Connecting a Drive folder now points NEW uploads at it (see the
 * writesToAfterSave block in PUT /api/settings). Files already in hosted
 * storage stay where they are and keep working — reads follow each row's own
 * `fileRef` — so moving them is a separate, deliberate step, and this is it.
 *
 * That split is why the move action is gated on files remaining rather than on
 * the current storage mode, as it was when this panel last existed. Back then
 * connecting changed nothing, so "still hosted" and "has files to move" were
 * the same condition; now a district is on Drive writes from the moment it
 * connects, and gating on the mode would hide the button exactly when there is
 * something to move.
 *
 * Both directions are offered, on the same rule: each button appears when there
 * are files its direction would move. A district that connected Drive and
 * changed its mind, or one downgraded to FREE with its records stranded in a
 * Drive it may no longer connect, gets a way back. The two are not mirror
 * images in what they do to the source — moving to Drive deletes the hosted
 * object behind it, moving to hosted leaves the district's Drive file exactly
 * where it is — and the copy under each button says so, because "move" reads
 * as "and remove" and only one of them means it.
 */

import { useCallback, useEffect, useState } from "react";
import ConfirmDialog from "@/components/confirm-dialog";
import { useRole } from "@/lib/role-context";
import { useDownload } from "@/lib/use-download";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAsyncAction } from "@/lib/use-async-action";

type FileCounts = { attachments: number; minutes: number; total: number };

type StorageStatus = {
  fileWritesTo: "hosted" | "drive";
  driveConfigured: boolean;
  hostedStorageConfigured: boolean;
  remaining: FileCounts;
  driveRemaining: FileCounts;
  /**
   * Present when there is no hosted storage: whether it can be set up, and
   * whether from here (a district's own copy) or only by the platform admin.
   */
  setup?: { canProvision: boolean; needsKey: boolean; reason: string | null; here: boolean } | null;
};

export default function FileStoragePanel() {
  const { tenantSlug } = useRole();
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const { download } = useDownload();
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Which direction is running, so the other button disables without
  // claiming to be the one working.
  const [busy, setBusy] = useState<string | null>(null);
  // Moving to Drive deletes the hosted copies, so it asks first.
  const [confirmMove, setConfirmMove] = useState(false);
  const [neonKey, setNeonKey] = useState("");


  const refresh = useCallback(async () => {
    const res = await fetch(`${prefix}/api/admin/storage/status`);
    if (!res.ok) {
      const json = await res.json().catch(() => null);
      throw new Error(json?.error ?? "Could not load file storage status.");
    }
    const json = (await res.json()) as { data: StorageStatus };
    setStatus(json.data);
  }, [prefix]);

  const setUpStorage = useAsyncAction(async () => {
    const key = neonKey.trim();
    const res = await fetch(`${prefix}/api/admin/storage/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(key ? { neonApiKey: key } : {}),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => null);
      throw new Error(json?.error ?? "Could not set up file storage.");
    }
    setNeonKey("");
    await refresh();
  }, { fallbackMessage: "Could not set up file storage." });

  useEffect(() => {
    refresh().catch((err: unknown) => {
      setError(err instanceof Error ? err.message : "Could not load file storage status.");
    });
  }, [refresh]);

  /**
   * Drain one direction's batches until nothing is left to move.
   *
   * Shared by both buttons because the batch protocol is identical — each POST
   * reports `migrated` and `remaining`, and the client keeps posting until
   * `remaining` hits zero. Only the endpoint and the wording differ.
   */
  const drain = useCallback(
    async (endpoint: string, label: string) => {
      setBusy(endpoint);
      setError(null);
      try {
        let remaining = -1;
        do {
          const res = await fetch(`${prefix}/api/admin/storage/${endpoint}`, { method: "POST" });
          const json = await res.json().catch(() => null);
          if (!res.ok) {
            throw new Error(json?.error ?? `${label} failed.`);
          }
          remaining = json?.data?.remaining ?? 0;
          await refresh();
          // A batch that moved nothing will move nothing next time either (the
          // job re-selects the same rows) — stop and surface its errors instead
          // of POSTing forever. Reads follow each row, so the un-moved files
          // keep working meanwhile.
          if ((json?.data?.migrated ?? 0) === 0 && remaining > 0) {
            const first = json?.data?.errors?.[0]?.message;
            throw new Error(
              first
                ? `Some files could not be moved (${remaining} remaining): ${first}`
                : `Some files could not be moved (${remaining} remaining). Check server logs.`
            );
          }
        } while (remaining > 0);
      } catch (err) {
        setError(err instanceof Error ? err.message : `${label} failed.`);
      } finally {
        setBusy(null);
      }
    },
    [prefix, refresh]
  );

  if (!status && !error) return null;

  const remaining = status?.remaining.total ?? 0;
  const inDrive = status?.driveRemaining.total ?? 0;
  // Writes go to hosted storage and there is none: nothing can be uploaded.
  const noUploads = !!status && status.fileWritesTo !== "drive" && !status.hostedStorageConfigured;

  return (
    <div className="mt-5 pt-5" data-setting="fileWritesTo" style={{ borderTop: "1px solid var(--border-light)" }}>
      <p className="font-medium mb-2" style={{ color: "var(--text-muted)", fontSize: "0.9375rem" }}>
        Where files are stored
      </p>
      {noUploads ? (
        <StorageSetupNotice
          setup={status?.setup ?? null}
          neonKey={neonKey}
          onKeyChange={setNeonKey}
          pending={setUpStorage.pending}
          error={setUpStorage.error}
          onSetUp={() => void setUpStorage.run()}
        />
      ) : (
        <p style={{ color: "var(--text)", fontSize: "0.9375rem", lineHeight: 1.5 }}>
          {status?.fileWritesTo === "drive"
            ? "New agenda attachments and approved minutes go to your district Google Drive."
            : "New agenda attachments and approved minutes go to private hosted storage."}
        </p>
      )}

      {remaining > 0 && (
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
          {remaining} file{remaining === 1 ? "" : "s"} still in hosted storage
          {status ? ` (${status.remaining.attachments} attachments, ${status.remaining.minutes} minutes)` : ""}
          . They stay readable where they are.
        </p>
      )}

      {status?.hostedStorageConfigured && (
        <button
          type="button"
          // Building the archive reads every hosted file, so it can take a
          // while to start: the download shelf shows it working.
          onClick={() =>
            download(`${prefix}/api/admin/storage/export-hosted`, { label: "Hosted files (ZIP)" })
          }
          className="mt-3 mr-3 inline-block px-4 py-2 rounded-lg font-medium cursor-pointer"
          style={{
            background: "var(--surface)",
            color: "var(--text)",
            border: "1px solid var(--border)",
            fontSize: "0.875rem",
          }}
        >
          Download hosted files as ZIP
        </button>
      )}

      {inDrive > 0 && (
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
          {inDrive} file{inDrive === 1 ? "" : "s"} stored in Google Drive
          {status ? ` (${status.driveRemaining.attachments} attachments, ${status.driveRemaining.minutes} minutes)` : ""}
          . They stay readable where they are.
        </p>
      )}

      {remaining > 0 && status?.driveConfigured && (
        <>
          <p className="mt-3" style={{ color: "var(--text-muted)", fontSize: "0.8125rem", lineHeight: 1.45 }}>
            Moving copies agenda attachments and approved minutes into Drive, then removes the
            hosted copy. Published agendas and Public Record copies from the hosted period are
            not backfilled — regenerate those from the app if you need them in Drive.
          </p>
          <button
            type="button"
            onClick={() => setConfirmMove(true)}
            disabled={busy !== null}
            className="mt-3 px-4 py-2 rounded-lg font-medium transition-opacity disabled:opacity-50"
            style={{ background: "var(--primary-600)", color: "white", fontSize: "0.875rem" }}
          >
            {busy === "migrate-to-drive" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
            {busy === "migrate-to-drive" ? "Moving files…" : "Move existing files to Google Drive"}
          </button>
        </>
      )}

      {inDrive > 0 && status?.hostedStorageConfigured && (
        <>
          <p className="mt-3" style={{ color: "var(--text-muted)", fontSize: "0.8125rem", lineHeight: 1.45 }}>
            Copying brings agenda attachments and approved minutes into private hosted storage and
            points new uploads there. <strong>Nothing is deleted from your Google Drive</strong> —
            the originals stay in your folders, and you can remove them yourself once you have
            checked the copies. Google Docs, Sheets and Slides are saved as PDF or XLSX snapshots,
            since hosted storage cannot hold a live Google file.
          </p>
          <button
            type="button"
            onClick={() => void drain("migrate-to-hosted", "Move to hosted storage")}
            disabled={busy !== null}
            className="mt-3 px-4 py-2 rounded-lg font-medium transition-opacity disabled:opacity-50"
            style={{
              background: "var(--surface)",
              color: "var(--text)",
              border: "1px solid var(--border)",
              fontSize: "0.875rem",
            }}
          >
            {busy === "migrate-to-hosted" && <Loader2 className="size-4 animate-spin inline-block mr-2 align-[-3px]" aria-hidden />}
            {busy === "migrate-to-hosted"
              ? "Copying files…"
              : "Copy Google Drive files to hosted storage"}
          </button>
        </>
      )}

      {error && (
        <p className="mt-2" role="alert" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>
          {error}
        </p>
      )}

      <ConfirmDialog
        open={confirmMove}
        onCancel={() => setConfirmMove(false)}
        title="Move files to Google Drive?"
        description={
          <>
            {remaining} file{remaining === 1 ? "" : "s"} will be copied into your Google Drive
            folder. Once each one is copied, its hosted copy is <strong>removed</strong>, so the
            Drive copy becomes the only one. A file that fails to copy keeps its hosted copy.
          </>
        }
        confirmLabel="Move files"
        busyLabel="Moving files…"
        onConfirm={async () => {
          // drain() reports failures through `error` and never rejects, so the
          // dialog's busy state lasts exactly as long as the move.
          await drain("migrate-to-drive", "Move to Google Drive");
          setConfirmMove(false);
        }}
      />
    </div>
  );
}

/**
 * "File uploads aren't set up yet", in Settings → Files. On a district's own
 * copy a superuser finishes it here: one click when a Neon key is already
 * configured, otherwise paste one. On the hosted product it says who to ask.
 */
function StorageSetupNotice({
  setup,
  neonKey,
  onKeyChange,
  pending,
  error,
  onSetUp,
}: {
  setup: StorageStatus["setup"] | null;
  neonKey: string;
  onKeyChange: (value: string) => void;
  pending: boolean;
  error: string | null;
  onSetUp: () => void;
}) {
  return (
    <div
      id="file-storage-setup"
      className="rounded-lg p-4 flex flex-col gap-3"
      style={{ border: "1px solid var(--border)", background: "var(--surface)" }}
    >
      <div>
        <p className="font-medium" style={{ color: "var(--text)", fontSize: "0.9375rem" }}>
          File uploads aren&apos;t set up yet
        </p>
        <p style={{ color: "var(--text-muted)", fontSize: "0.875rem", lineHeight: 1.5 }}>
          Agenda attachments and approved minutes need somewhere to go. Set up file storage in your
          Neon project{setup?.here ? "" : ", or connect Google Drive"}.
        </p>
      </div>

      {setup?.here && setup.canProvision ? (
        <div>
          <Button size="sm" loading={pending} onClick={onSetUp}>
            Set up file storage
          </Button>
        </div>
      ) : setup?.here && setup.needsKey ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (neonKey.trim()) onSetUp();
          }}
        >
          <label htmlFor="settings-neon-key" style={{ color: "var(--text)", fontSize: "0.875rem", lineHeight: 1.5 }}>
            Paste a Neon API key. In Vercel open <strong>Storage → your Neon database → Open in Neon</strong>,
            then in Neon <strong>Account settings → API keys → Create</strong>. BoardDrive finds your project
            with it.
          </label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="settings-neon-key"
              type="password"
              autoComplete="off"
              placeholder="napi_…"
              value={neonKey}
              onChange={(e) => onKeyChange(e.target.value)}
              className="max-w-sm"
            />
            <Button size="sm" type="submit" loading={pending} disabled={!neonKey.trim()}>
              Set up file storage
            </Button>
          </div>
        </form>
      ) : setup?.here && setup.reason ? (
        <p style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>{setup.reason}</p>
      ) : (
        <p style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
          Ask your BoardDrive administrator to set up file storage for your district.
        </p>
      )}

      {error && (
        <p role="alert" style={{ color: "var(--danger)", fontSize: "0.875rem" }}>
          {error}
        </p>
      )}
    </div>
  );
}
