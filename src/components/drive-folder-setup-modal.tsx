"use client";

/**
 * The Drive folder setup run as a dialog of its own — what a pick or manual
 * entry made straight from the settings page opens.
 *
 * The run itself lives in `useDriveFolderSetup` and its display in
 * `DriveFolderSetupSteps`; both are shared with the Connect Google Drive modal,
 * which hosts the same run inline because it is already a dialog. Read the
 * hook's header for what the three steps do and why the share step is
 * best-effort with exactly one exception.
 */

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import DriveFolderSetupSteps from "@/components/drive-folder-setup-steps";
import { useDriveFolderSetup, type SetupTarget } from "@/components/use-drive-folder-setup";

export type { SetupTarget };

interface Props {
  open: boolean;
  target: SetupTarget;
  tenantSlug: string | null;
  onClose: () => void;
  /** Fired once the PUT actually persists — independent of whether the write-access test that follows succeeds, since the folder IS saved at that point regardless. */
  onSaved: (folderId: string, name: string | null) => void;
}

export default function DriveFolderSetupModal({ open, target, tenantSlug, onClose, onSaved }: Props) {
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const state = useDriveFolderSetup({ active: open, target, prefix, onSaved });

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md p-6" showCloseButton>
        <DialogTitle
          className="font-semibold tracking-tight mb-1"
          style={{ fontFamily: "var(--font-display)", fontSize: "1.125rem", color: "var(--text)" }}
        >
          {state.title}
        </DialogTitle>
        {target.folderName && (
          <p className="mb-4 truncate" style={{ color: "var(--text-muted)", fontSize: "0.875rem" }}>
            {target.folderName}
          </p>
        )}
        <DriveFolderSetupSteps state={state} target={target} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}
