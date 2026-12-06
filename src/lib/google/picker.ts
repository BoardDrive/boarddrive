/**
 * Google Picker types and script loading, shared by every component that opens
 * a Picker (attachment upload, minutes upload, Drive setup wizard).
 *
 * Browser-only: `loadPicker()` touches `document`, so call it from an effect.
 * The `declare global` block below is the single definition of `window.gapi` /
 * `window.google` for the whole app.
 */

export interface GooglePickerDocsView {
  setIncludeFolders: (include: boolean) => GooglePickerDocsView;
  setSelectFolderEnabled: (enabled: boolean) => GooglePickerDocsView;
  /** Show Shared Drives in this view (needs the SUPPORT_DRIVES feature too). */
  setEnableDrives: (enabled: boolean) => GooglePickerDocsView;
  setParent: (folderId: string) => GooglePickerDocsView;
  setStarred: (starred: boolean) => GooglePickerDocsView;
  setOwnedByMe: (owned: boolean) => GooglePickerDocsView;
  setQuery: (query: string) => GooglePickerDocsView;
  setMode: (mode: string) => GooglePickerDocsView;
  setMimeTypes: (mimeTypes: string) => GooglePickerDocsView;
  setLabel: (label: string) => GooglePickerDocsView;
}

export interface GooglePickerViewGroup {
  addView: (view: unknown) => GooglePickerViewGroup;
  addLabel: (label: string) => GooglePickerViewGroup;
}

export interface GooglePickerDoc {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes?: number;
}

export interface GooglePickerBuilder {
  setOAuthToken: (token: string) => GooglePickerBuilder;
  setDeveloperKey: (key: string) => GooglePickerBuilder;
  setAppId: (id: string) => GooglePickerBuilder;
  addView: (view: unknown) => GooglePickerBuilder;
  addViewGroup: (group: GooglePickerViewGroup) => GooglePickerBuilder;
  setCallback: (
    cb: (data: { action: string; docs?: GooglePickerDoc[] }) => void
  ) => GooglePickerBuilder;
  enableFeature: (feature: string) => GooglePickerBuilder;
  setTitle: (title: string) => GooglePickerBuilder;
  setSize: (width: number, height: number) => GooglePickerBuilder;
  build: () => { setVisible: (v: boolean) => void };
}

declare global {
  interface Window {
    gapi: {
      load: (api: string, callback: () => void) => void;
      client: { load: (api: string, version: string) => Promise<void> };
    };
    google: {
      picker: {
        PickerBuilder: new () => GooglePickerBuilder;
        ViewId: Record<string, string>;
        ViewGroup: new (view: unknown) => GooglePickerViewGroup;
        DocsView: new (viewId?: string) => GooglePickerDocsView;
        Action: { PICKED: string; CANCEL: string };
        Feature: Record<string, string>;
      };
    };
  }
}

const PICKER_SCRIPT_SRC = "https://apis.google.com/js/api.js";

/**
 * Load the Picker API and call `onReady` once `window.google.picker` exists.
 * Safe to call from several components at once — the shared `api.js` tag is
 * only injected the first time.
 */
export function loadPicker(onReady: () => void): void {
  if (typeof window === "undefined") return;
  if (window.google?.picker) {
    onReady();
    return;
  }

  const existing = document.querySelector(`script[src="${PICKER_SCRIPT_SRC}"]`);
  if (existing) {
    existing.addEventListener("load", () => {
      window.gapi.load("picker", onReady);
    });
    return;
  }

  const script = document.createElement("script");
  script.src = PICKER_SCRIPT_SRC;
  script.async = true;
  script.onload = () => {
    window.gapi.load("picker", onReady);
  };
  document.body.appendChild(script);
}
