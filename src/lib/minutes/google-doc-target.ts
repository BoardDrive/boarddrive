/**
 * Where a minutes export to Google lands — the choice, its district default,
 * and the request shape. Client-safe: the export dialogs, the settings page and
 * both export routes share it.
 *
 * Two places a Doc can go:
 *
 *   "meeting-folder"  The meeting's folder in the district's Shared Drive,
 *                     written by the district's service account. Only offered
 *                     while the district writes its files to Drive.
 *   "my-drive"        A folder the person picks in their own Google Drive,
 *                     written with their own token. They own the Doc and can
 *                     move, rename and file it with their other drafts —
 *                     which a Shared Drive file does not allow a Contributor
 *                     or Content manager to do.
 *
 * Which one the dialog preselects is the district's choice
 * (`minutesGoogleDocTarget`, Settings › Minutes Tools); the person can change it
 * per export. Unset means the meeting folder, which is what every export did
 * before the choice existed.
 */
export const MINUTES_GOOGLE_DOC_TARGET_SETTING_KEY = "minutesGoogleDocTarget";

export const MINUTES_GOOGLE_DOC_TARGETS = ["meeting-folder", "my-drive"] as const;
export type MinutesGoogleDocTarget = (typeof MINUTES_GOOGLE_DOC_TARGETS)[number];

export function isMinutesGoogleDocTarget(value: unknown): value is MinutesGoogleDocTarget {
  return value === "meeting-folder" || value === "my-drive";
}

/** The district's stored default, unset or junk reading as the meeting folder. */
export function minutesGoogleDocTargetFrom(value: unknown): MinutesGoogleDocTarget {
  return value === "my-drive" ? "my-drive" : "meeting-folder";
}

/**
 * What the export dialog can offer, resolved on the server before it opens.
 *
 * `meetingFolder` is false when the district keeps its files in hosted storage
 * (or the meeting has no Drive folder): then "my-drive" is the only place a Doc
 * can go. `preferred` is the district default, already narrowed to something
 * that is available.
 */
export interface MinutesGoogleDocTargets {
  meetingFolder: boolean;
  preferred: MinutesGoogleDocTarget;
}

export const NO_MEETING_FOLDER_TARGETS: MinutesGoogleDocTargets = {
  meetingFolder: false,
  preferred: "my-drive",
};

/** The body both export routes accept. Absent → the pre-choice behaviour. */
export interface MinutesGoogleDocTargetRequest {
  target: MinutesGoogleDocTarget;
  /** "my-drive" only: a folder picked in their Drive. Absent → My Drive root. */
  folderId?: string;
}

/** Drive ids are URL-safe base64-ish; anything else is not one. */
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{10,200}$/;

/**
 * Validate an export body. `null` for no choice at all (an older client, or a
 * caller that wants the default); `{ error }` for one that is malformed.
 */
export function parseMinutesGoogleDocTargetRequest(
  body: unknown
): MinutesGoogleDocTargetRequest | null | { error: string } {
  if (body === null || body === undefined) return null;
  if (typeof body !== "object") return { error: "Invalid request body" };
  const { target, folderId } = body as { target?: unknown; folderId?: unknown };
  if (target === undefined) return null;
  if (!isMinutesGoogleDocTarget(target)) return { error: "target must be meeting-folder or my-drive" };
  if (folderId === undefined || folderId === null || folderId === "") return { target };
  if (target !== "my-drive") return { error: "folderId is only accepted with my-drive" };
  if (typeof folderId !== "string" || !DRIVE_ID_RE.test(folderId)) {
    return { error: "folderId is not a Drive folder id" };
  }
  return { target, folderId };
}

/**
 * The person's last-picked folder, remembered per browser so the dialog can
 * offer it again. A convenience only: the server re-checks the folder on every
 * export, and a lost or stale entry just means picking again.
 */
export const LAST_MY_DRIVE_FOLDER_STORAGE_KEY = "bd:minutesGoogleDocFolder";

export interface RememberedFolder {
  id: string;
  name: string;
}

export function readRememberedFolder(): RememberedFolder | null {
  try {
    const raw = window.localStorage.getItem(LAST_MY_DRIVE_FOLDER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RememberedFolder>;
    if (typeof parsed.id !== "string" || !DRIVE_ID_RE.test(parsed.id)) return null;
    return { id: parsed.id, name: typeof parsed.name === "string" ? parsed.name : "" };
  } catch {
    return null;
  }
}

export function rememberFolder(folder: RememberedFolder | null): void {
  try {
    if (folder) {
      window.localStorage.setItem(LAST_MY_DRIVE_FOLDER_STORAGE_KEY, JSON.stringify(folder));
    } else {
      window.localStorage.removeItem(LAST_MY_DRIVE_FOLDER_STORAGE_KEY);
    }
  } catch {
    // Private window or blocked storage: the dialog simply asks again next time.
  }
}
