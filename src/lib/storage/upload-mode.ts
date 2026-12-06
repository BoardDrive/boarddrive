import type { FileWritesTo } from "./types";

export type UploadMode = "hosted" | "drive" | "blocked-hosted" | "blocked-drive";

/**
 * Where FileUpload should send bytes. Connecting Drive does not select the
 * Drive path — only an explicit `fileWritesTo === "drive"` does. Unknown /
 * failed config reads fail toward hosted so staff are not sent to Drive setup.
 */
export function resolveUploadMode(input: {
  fileWritesTo: FileWritesTo | string | null | undefined;
  hostedStorageConfigured: boolean;
  googleDriveConfigured: boolean;
}): UploadMode {
  const writesTo = input.fileWritesTo === "drive" ? "drive" : "hosted";
  if (writesTo === "drive") {
    return input.googleDriveConfigured ? "drive" : "blocked-drive";
  }
  return input.hostedStorageConfigured ? "hosted" : "blocked-hosted";
}

/**
 * Is "Pick from Google Drive" available?
 *
 * The Picker is a file *source*, not a destination, and those are separate
 * questions. It reads from the signed-in user's own Drive under the
 * `drive.file` grant that the act of picking confers — the district service
 * account and its Shared Drive are not involved on that side at all. So a
 * district with no Drive setup whatsoever can still pick a file: the server
 * downloads it and stores it wherever `fileWritesTo` says, exactly as if it
 * had been uploaded from disk.
 *
 * This does NOT weaken the rule that connecting Drive must not redirect writes
 * (see resolveUploadMode) — picking never changes where bytes land. The check
 * used to require `fileWritesTo === "drive"`, which conflated source with
 * destination and left hosted districts downloading from Drive by hand purely
 * to re-upload the same file.
 *
 * Drive writes still require a configured Shared Drive, because that is where
 * the copy is placed.
 */
export function isDrivePickerVisible(input: {
  fileWritesTo: FileWritesTo | string | null | undefined;
  googleDriveConfigured: boolean;
  pickerReady: boolean;
}): boolean {
  if (!input.pickerReady) return false;
  if (input.fileWritesTo === "drive") return input.googleDriveConfigured;
  return true;
}
