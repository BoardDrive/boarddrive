"use client";

import dynamic from "next/dynamic";
import { useRole } from "@/lib/role-context";
import { useSettingsModal } from "@/lib/settings-modal-context";

/**
 * Mounts the Connect Google Drive flow at the SHELL, beside the settings
 * modal rather than inside it.
 *
 * It is started from Settings → Meeting, which is where it used to render —
 * and that was the bug. Google appends the Picker straight to `<body>`, a
 * modal Radix dialog puts `pointer-events: none` there, and a Picker opened
 * from inside settings therefore painted and ignored every click. Dropping
 * the settings dialog's modality instead is not an option: Radix renders
 * `modal ? <DialogContentModal> : <DialogContentNonModal>`, so flipping that
 * prop remounts the panel subtree and takes the connect flow down with it
 * (tried in 4971e81, reverted in a20f82b).
 *
 * Out here the connect modal is the only dialog on the page, which is what
 * makes its own `modal={!pickerOpen}` enough — it keeps its state above its
 * Dialog, so its remount costs nothing.
 *
 * No `everOpened` warm-up like SettingsModalMount: this opens once per
 * district, ever, so pre-loading the chunk for everyone would buy nothing.
 */
const DriveConnectModal = dynamic(() => import("@/components/drive-connect-modal"), {
  ssr: false,
  // Blank rather than a spinner, for the same reason as ModalOpening in
  // SettingsModalMount: a fallback card between the click and the dialog
  // reads as a glitch, and the gap is short.
  loading: () => null,
});

export default function DriveConnectMount() {
  const { connectDriveOpen, closeConnectDrive } = useSettingsModal();
  const { role, user, tenantSlug } = useRole();

  // Same gate as the settings modal itself — connecting a Drive is a
  // superuser act, and the routes behind it check again server-side.
  const canUse = !!user && (role === "SUPERUSER" || role === "PLATFORM_ADMIN");
  if (!canUse || !connectDriveOpen) return null;

  return (
    <DriveConnectModal
      open
      tenantSlug={tenantSlug}
      // Nothing to carry back: closing reopens Settings → Meeting, which
      // remounts and reads the saved folder from the server.
      onSaved={() => {}}
      onClose={closeConnectDrive}
    />
  );
}
