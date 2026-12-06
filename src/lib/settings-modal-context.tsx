"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

/** Stable ids for each settings modal panel — match the old sub-nav hrefs. */
export type SettingsPanelId =
  | "meeting"
  | "meeting-tools"
  | "minutes-tools"
  | "templates"
  | "users"
  | "billing"
  | "districts"
  | "help-insights"
  | "ai-tools"
  | "policies"
  | "google"
  | "ai"
  | "prompts";

export const SETTINGS_PANEL_PATHS: Record<SettingsPanelId, string> = {
  meeting: "/admin/settings/meeting",
  "meeting-tools": "/admin/settings/meeting-tools",
  "minutes-tools": "/admin/settings/minutes-tools",
  templates: "/admin/settings/templates",
  users: "/admin/users",
  billing: "/admin/settings/billing",
  districts: "/platform/tenants",
  "help-insights": "/admin/help-insights",
  "ai-tools": "/admin/settings/ai-tools",
  policies: "/admin/settings/policies",
  google: "/admin/settings/google",
  ai: "/admin/settings/ai",
  prompts: "/admin/prompts",
};

/** Map a (rewritten, unslugged) pathname to a settings panel, if any. */
export function settingsPanelFromPathname(pathname: string): SettingsPanelId | null {
  const path = pathname.replace(/^\/[^/]+(?=\/admin\/|\/platform\/)/, "") || pathname;
  const entries = Object.entries(SETTINGS_PANEL_PATHS) as [SettingsPanelId, string][];
  for (const [id, href] of entries) {
    if (path === href || path.startsWith(href + "/")) return id;
  }
  if (path === "/admin/settings" || path.startsWith("/admin/settings/")) return "meeting";
  // The sign-in logging test is a real page, not a settings panel. The
  // catch-all below would otherwise open Meeting settings and park on the
  // dashboard, so the page could never render.
  if (path === "/admin/auth-test" || path.startsWith("/admin/auth-test/")) return null;
  if (path === "/admin" || path.startsWith("/admin/")) return "meeting";
  return null;
}

interface SettingsModalContextValue {
  open: boolean;
  everOpened: boolean;
  panel: SettingsPanelId;
  /**
   * Open settings, optionally on `panel`. `anchor` scrolls to one setting on
   * it — the same `data-setting` / `data-tour` / id strings the search index
   * uses (src/lib/settings-search.ts), revealed by `revealSetting()`.
   */
  openSettings: (panel?: SettingsPanelId, anchor?: string) => void;
  /** Setting to scroll to once its panel renders. The nonce lets the same
   * anchor be asked for twice in a row and still re-scroll. */
  pendingAnchor: { anchor: string; nonce: number } | null;
  setPendingAnchor: (anchor: string | null) => void;
  setPanel: (panel: SettingsPanelId) => void;
  closeSettings: () => void;
  /**
   * The Connect Google Drive flow, which runs INSTEAD of the settings dialog
   * rather than on top of it.
   *
   * It is started from a settings panel but cannot live there. Google appends
   * the Picker straight to `<body>`, and a modal Radix dialog puts
   * `pointer-events: none` on `<body>` — so a Picker opened from inside
   * settings paints and then ignores every click. Dropping the settings
   * dialog's own modality does not fix it either: Radix renders
   * `modal ? <DialogContentModal> : <DialogContentNonModal>`, two different
   * component types, so flipping that prop REMOUNTS the whole panel subtree
   * and tears down the very flow it was trying to unblock (a20f82b reverted
   * exactly that attempt).
   *
   * So the connect modal is mounted at the shell instead, beside the settings
   * modal rather than within it, and opening it closes settings. That leaves
   * it the only dialog on the page, which is what makes its own
   * `modal={!pickerOpen}` sufficient — DriveConnectModal keeps its state
   * above its Dialog, so a remount there costs nothing.
   *
   * Closing it reopens settings on the Meeting panel. That panel remounts and
   * refetches, so it picks up a folder the flow just saved without anything
   * being plumbed back through here.
   */
  connectDriveOpen: boolean;
  openConnectDrive: () => void;
  closeConnectDrive: () => void;
}

const SettingsModalContext = createContext<SettingsModalContextValue | null>(null);

export function SettingsModalProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const [panel, setPanelState] = useState<SettingsPanelId>("meeting");
  const [connectDriveOpen, setConnectDriveOpen] = useState(false);
  const [pendingAnchor, setPendingAnchorState] = useState<{ anchor: string; nonce: number } | null>(null);

  const setPendingAnchor = useCallback((anchor: string | null) => {
    setPendingAnchorState(anchor ? { anchor, nonce: Date.now() } : null);
  }, []);

  const openSettings = useCallback((next?: SettingsPanelId, anchor?: string) => {
    if (next) setPanelState(next);
    setPendingAnchor(anchor ?? null);
    setEverOpened(true);
    setOpen(true);
  }, [setPendingAnchor]);

  const setPanel = useCallback((next: SettingsPanelId) => {
    setPanelState(next);
  }, []);

  const closeSettings = useCallback(() => {
    // Flush in-progress field edits (settings pages autosave on blur).
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    setOpen(false);
  }, []);

  const openConnectDrive = useCallback(() => {
    // Through closeSettings, not a bare setOpen(false): leaving the panel has
    // to flush a half-typed field the same way dismissing it does.
    closeSettings();
    setConnectDriveOpen(true);
  }, [closeSettings]);

  const closeConnectDrive = useCallback(() => {
    setConnectDriveOpen(false);
    // Back where they came from. Meeting is where the Connect button lives,
    // and the panel remounts, so a folder the flow just saved is read back
    // from the server rather than pushed here.
    setPanelState("meeting");
    setEverOpened(true);
    setOpen(true);
  }, []);

  const value = useMemo(
    () => ({
      open,
      everOpened,
      panel,
      openSettings,
      pendingAnchor,
      setPendingAnchor,
      setPanel,
      closeSettings,
      connectDriveOpen,
      openConnectDrive,
      closeConnectDrive,
    }),
    [
      open,
      everOpened,
      panel,
      openSettings,
      pendingAnchor,
      setPendingAnchor,
      setPanel,
      closeSettings,
      connectDriveOpen,
      openConnectDrive,
      closeConnectDrive,
    ]
  );

  return (
    <SettingsModalContext.Provider value={value}>{children}</SettingsModalContext.Provider>
  );
}

export function useSettingsModal() {
  const ctx = useContext(SettingsModalContext);
  if (!ctx) {
    throw new Error("useSettingsModal must be used within SettingsModalProvider");
  }
  return ctx;
}
