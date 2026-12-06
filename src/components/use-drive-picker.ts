"use client";

/**
 * Opening the Google Picker on this district's Drive, for whoever needs it.
 *
 * The Picker runs in the ADMIN's own Drive session — their token, from
 * `/api/drive/picker-token` — so it can only ever show drives that admin
 * already has access to, and the per-file grant it hands back is what lets the
 * share step work on a folder nothing else has given us access to.
 *
 * Shared by the folder field on the settings pages and by the Connect Google
 * Drive modal. Both offer the same "or paste a folder id" fallback, so failures
 * are reported through `onError` rather than rendered here: each host decides
 * whether that means revealing a hidden field or just showing a line of text.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { loadPicker, type GooglePickerDoc } from "@/lib/google/picker";
import { getPublicConfig } from "@/lib/public-config";
import { DRIVE_ACCESS_REQUIRED, startDriveConnect } from "@/lib/google/drive-access";

interface DrivePickerState {
  /** Null while the keys are still being fetched; false when none are configured. */
  configured: boolean | null;
  /** Keys present AND the Picker script loaded. */
  ready: boolean;
  opening: boolean;
  open: () => Promise<void>;
}

export function useDrivePicker({
  prefix,
  onPicked,
  onError,
  onShown,
  onDismissed,
  view = "shared-drives",
  title = "Choose your Agendas folder",
  fallbackHint = "enter the folder ID below",
}: {
  prefix: string;
  onPicked: (doc: { folderId: string; folderName: string | null }) => void;
  onError: (message: string) => void;
  /**
   * The Picker is now on screen. A host that is itself a dialog needs this:
   * the Picker renders outside its DOM, so the dialog has to get out of the
   * way rather than treat those clicks as "interact outside" — see
   * DriveConnectModal.
   */
  onShown?: () => void;
  /** The Picker closed without a pick, or never opened. Pairs with onShown. */
  onDismissed?: () => void;
  /**
   * Which Drive to browse. "shared-drives" (the default) is the setup flow's
   * view; "my-drive" is the person's own folders, for the minutes export's
   * "Save to".
   */
  view?: "shared-drives" | "my-drive";
  /** The Picker's own heading. */
  title?: string;
  /** How the error text names the host's fallback ("…, or <hint>."). */
  fallbackHint?: string;
}): DrivePickerState {
  const [pickerKeys, setPickerKeys] = useState<{ apiKey: string; appId: string } | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [scriptReady, setScriptReady] = useState(false);
  const [opening, setOpening] = useState(false);
  // State alone cannot refuse a same-tick double-click: both clicks run against
  // the render where `opening` is still false. The ref is what stops a second
  // Picker; `opening` is what callers draw (spinner + disabled).
  const openingRef = useRef(false);

  useEffect(() => {
    loadPicker(() => setScriptReady(true));
  }, []);

  useEffect(() => {
    let alive = true;
    getPublicConfig(prefix)
      .then((data) => {
        if (!alive) return;
        if (data?.googlePickerApiKey && data.googleAppId) {
          setPickerKeys({ apiKey: data.googlePickerApiKey, appId: data.googleAppId });
          setConfigured(true);
        } else {
          setPickerKeys(null);
          setConfigured(false);
        }
      })
      .catch(() => {
        if (!alive) return;
        setPickerKeys(null);
        setConfigured(false);
      });
    return () => {
      alive = false;
    };
  }, [prefix]);

  const open = useCallback(async () => {
    if (!pickerKeys || !scriptReady || openingRef.current) return;
    openingRef.current = true;
    setOpening(true);

    let accessToken: string;
    try {
      const tokenRes = await fetch(`${prefix}/api/drive/picker-token`);
      const tokenData = await tokenRes.json().catch(() => ({}));
      // First use of their own Drive: Google asks for the grant now rather
      // than at sign-in (src/lib/google/drive-access.ts), then returns here.
      if (tokenData?.code === DRIVE_ACCESS_REQUIRED) {
        startDriveConnect(prefix);
        return;
      }
      if (!tokenRes.ok || !tokenData?.data?.accessToken) {
        onError(
          `Couldn't reach your Google Drive. Sign in with Google (or sign out and back in), or ${fallbackHint}.`
        );
        onDismissed?.();
        return;
      }
      accessToken = tokenData.data.accessToken;
    } catch {
      onError(`Couldn't reach your Google Drive. Try again, or ${fallbackHint}.`);
      onDismissed?.();
      return;
    } finally {
      openingRef.current = false;
      setOpening(false);
    }

    try {
      const { ViewId, DocsView, Feature } = window.google.picker;

      // Folders and Shared Drives, navigable and selectable.
      //
      // A Shared Drive ROOT cannot be returned as a selection, whatever this
      // view is configured with. `setSelectFolderEnabled` + `setEnableDrives`
      // let an admin navigate into a drive and select folders within it; the
      // drive itself stays navigation-only. Dropping an explicit folder
      // `setMimeTypes` filter was tried and changed nothing — the limitation
      // is the Picker's, not the filter's.
      //
      // Nothing depends on getting one back any more: the folder an admin
      // selects becomes the root folder directly, so a drive root was only
      // ever needed by the create-a-folder-inside path that no longer exists.
      const foldersView =
        view === "my-drive"
          ? new DocsView(ViewId.FOLDERS)
              .setIncludeFolders(true)
              .setSelectFolderEnabled(true)
              .setOwnedByMe(true)
              .setLabel("My Drive")
          : new DocsView(ViewId.FOLDERS)
              .setIncludeFolders(true)
              .setSelectFolderEnabled(true)
              .setEnableDrives(true)
              .setLabel("Shared drives");

      const picker = new window.google.picker.PickerBuilder()
        .setOAuthToken(accessToken)
        .setDeveloperKey(pickerKeys.apiKey)
        .setAppId(pickerKeys.appId)
        .setTitle(title)
        .addView(foldersView)
        .enableFeature(Feature.SUPPORT_DRIVES)
        .setCallback((data: { action: string; docs?: GooglePickerDoc[] }) => {
          // PICKED and CANCEL are the terminal actions. LOADED also arrives
          // here and must fall through untouched: treating "anything that is
          // not PICKED" as a dismissal would fire the moment the Picker
          // finishes loading, closing it before it is used.
          if (data.action === window.google.picker.Action.CANCEL) {
            onDismissed?.();
            return;
          }
          if (data.action !== window.google.picker.Action.PICKED) return;
          const doc = data.docs?.[0];
          if (!doc) return;
          // The picked folder IS the root folder. Nothing is created — see
          // useDriveFolderSetup's header for why the create-inside path was
          // dropped rather than kept as an option.
          onPicked({ folderId: doc.id, folderName: doc.name });
        })
        .build();

      picker.setVisible(true);
      onShown?.();
    } catch (e) {
      console.error("[use-drive-picker] picker failed:", e);
      onError(`Couldn't open the Drive picker. Try again, or ${fallbackHint}.`);
      onDismissed?.();
    }
  }, [pickerKeys, scriptReady, prefix, onPicked, onError, onShown, onDismissed, view, title, fallbackHint]);

  return { configured, ready: !!pickerKeys && scriptReady, opening, open };
}
