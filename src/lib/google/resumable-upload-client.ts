/**
 * Browser-side helpers for Google Drive resumable uploads.
 *
 * The server mints a session URI; the browser PUTs bytes directly to Google.
 * On success Google usually returns a File JSON body, but CORS or a missing
 * Content-Range header can yield an empty body — we fall back to the Location
 * header and a GET status query on the session URI.
 */

const DRIVE_FILE_ID_RE = /\/files\/([a-zA-Z0-9_-]+)/;

/** Extract a Drive file id from a completed upload XHR response. */
export function driveFileIdFromXhr(xhr: XMLHttpRequest): string | null {
  const text = xhr.responseText?.trim();
  if (text) {
    try {
      const parsed = JSON.parse(text) as { id?: string };
      if (typeof parsed.id === "string" && parsed.id.length > 0) return parsed.id;
    } catch {
      // Fall through to Location / status query.
    }
  }

  const location = xhr.getResponseHeader("Location");
  if (location) {
    const match = location.match(DRIVE_FILE_ID_RE);
    if (match?.[1]) return match[1];
  }

  return null;
}

/** Query upload status when the PUT response did not include a file id. */
export async function queryDriveUploadFileId(sessionUri: string): Promise<string | null> {
  try {
    const res = await fetch(sessionUri, { method: "GET" });
    if (!res.ok) return null;
    const text = (await res.text()).trim();
    if (!text) return null;
    const parsed = JSON.parse(text) as { id?: string };
    return typeof parsed.id === "string" && parsed.id.length > 0 ? parsed.id : null;
  } catch {
    return null;
  }
}

/**
 * PUT a file to a Drive resumable session, resolving with the completed XHR.
 *
 * XHR rather than fetch because this is the only way to get upload progress
 * events, and these uploads are large enough that a progress bar matters.
 */
function putToDriveResumableSession(
  sessionUri: string,
  file: File,
  onProgress?: (pct: number) => void
): Promise<XMLHttpRequest> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", sessionUri, true);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    // Single-chunk upload: without Content-Range Google may complete the bytes
    // but omit the File metadata in the response body.
    if (file.size > 0) {
      xhr.setRequestHeader("Content-Range", `bytes 0-${file.size - 1}/${file.size}`);
    }

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onerror = () => reject(new Error("Upload to Google Drive failed."));
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(`Upload to Google Drive failed (${xhr.status}).`));
        return;
      }
      resolve(xhr);
    };
    xhr.send(file);
  });
}

/**
 * PUT a file to a Drive resumable session. Resolves when Google returns 2xx.
 * Does not parse a file id — callers that need one should resolve server-side,
 * which is the more reliable path when CORS hides the completion body.
 */
export async function uploadBytesToDriveResumableSession(
  sessionUri: string,
  file: File,
  onProgress?: (pct: number) => void
): Promise<void> {
  await putToDriveResumableSession(sessionUri, file, onProgress);
}

/** PUT a file to a Drive resumable session and return the new file id. */
export async function putFileToDriveResumableSession(
  sessionUri: string,
  file: File,
  onProgress?: (pct: number) => void
): Promise<string> {
  const xhr = await putToDriveResumableSession(sessionUri, file, onProgress);

  const fromXhr = driveFileIdFromXhr(xhr);
  if (fromXhr) return fromXhr;

  const fromStatus = await queryDriveUploadFileId(sessionUri);
  if (fromStatus) return fromStatus;

  throw new Error("Google Drive did not return a file id.");
}
