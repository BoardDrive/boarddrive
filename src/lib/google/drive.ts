import { auth as googleAuth, drive as driveApi } from "@googleapis/drive";
import { getDriveAuthFor } from "./credentials";
import { type DriveCredential, type ShareGranteeType } from "./drive-credential";
import { platformFetch } from "./gaxios-fetch";
import { Readable } from "stream";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { getTenantId } from "@/lib/tenant";
import { eq } from "drizzle-orm";
import { getTenantSetting, getPlatformSetting } from "@/lib/settings";
import { OFFICE_GOOGLE_IMPORT_TYPES } from "@/lib/office-preview";

const DRAFT_FOLDER_PREFIX = "Draft - ";

/**
 * Folder name for a meeting. DRAFT and REVIEW meetings are prefixed with "Draft - " so
 * they're visually distinct in Drive; PUBLISHED and ARCHIVED meetings drop the prefix.
 */
export function meetingFolderName(
  status: "DRAFT" | "REVIEW" | "PUBLISHED" | "ARCHIVED",
  date: string,
  title: string
): string {
  const base = `${date} ${title}`;
  return status === "DRAFT" || status === "REVIEW" ? `${DRAFT_FOLDER_PREFIX}${base}` : base;
}

/**
 * No Drive credential at all — distinct from a Drive call that failed.
 *
 * Callers that report to an admin need to tell these apart: "try again in a
 * minute" is the wrong advice for a deployment that has never had a service
 * account key, and it is the advice they got, because this arrived as a bare
 * Error indistinguishable from a network blip.
 */
export class DriveNotConfiguredError extends Error {
  constructor() {
    super("Google Drive is not configured — set googleServiceAccountKey in Admin → Settings");
    this.name = "DriveNotConfiguredError";
  }
}

async function getDriveAuth(cred: DriveCredential) {
  const auth = await getDriveAuthFor(cred);
  if (!auth) throw new DriveNotConfiguredError();
  return auth;
}

async function getDriveClient(cred: DriveCredential) {
  return driveApi({ version: "v3", auth: await getDriveAuth(cred), fetchImplementation: platformFetch });
}

/** The part of a Google auth client a multipart upload needs. */
interface UploadAuthClient {
  request<T>(opts: {
    url: string;
    method: "POST";
    params: Record<string, string | boolean>;
    headers: Record<string, string>;
    data: Buffer;
    fetchImplementation: typeof fetch;
  }): Promise<{ data: T }>;
}

/**
 * Create a Drive file from metadata plus bytes in one `multipart/related`
 * request whose body we build ourselves.
 *
 * Don't hand this back to `drive.files.create({ requestBody, media })` with a
 * stream. That body is a stream (googleapis pipes the parts through a
 * PassThrough), so it goes out with no Content-Length. Under Node 26, whose
 * `fetch` (undici 8) speaks HTTP/2 to Google by default, Drive's upload
 * service refused it: "Unsupported content with type: …wordprocessingml.document"
 * on every minutes export (Sentry BOARDDRIVE-APP-5). Vercel moved production
 * to Node 26 on its own on 2026-10-29, because `engines.node` is a range
 * (`>=20`) and a range overrides the project's Node setting. Node 22's undici
 * sends the same stream over HTTP/1.1 chunked, which Drive accepts, so dev
 * kept working. A Buffer body carries an exact Content-Length on either
 * protocol.
 *
 * It also takes googleapis' `typeof window` check out of the path: with a
 * global `window` defined, its "browser" body builder silently drops any
 * non-string part. `drive-multipart.test.ts` holds both.
 */
export async function multipartCreate<T>(
  authClient: UploadAuthClient,
  metadata: Record<string, unknown>,
  mediaMimeType: string,
  bytes: Buffer,
  fields: string
): Promise<T> {
  const boundary = `boarddrive-${crypto.randomUUID()}`;
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n` +
        `${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\ncontent-type: ${mediaMimeType}\r\n\r\n`,
      "utf8"
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--`, "utf8"),
  ]);
  const res = await authClient.request<T>({
    url: "https://www.googleapis.com/upload/drive/v3/files",
    method: "POST",
    params: { uploadType: "multipart", supportsAllDrives: true, fields },
    headers: { "content-type": `multipart/related; boundary=${boundary}` },
    data: body,
    fetchImplementation: platformFetch,
  });
  return res.data;
}

/**
 * Create a folder in Google Drive. Returns the folder ID.
 * supportsAllDrives: true allows access to Google Shared Drives (not just My Drive).
 */
export async function createFolder(
  cred: DriveCredential,
  name: string,
  parentFolderId?: string
): Promise<string> {
  const drive = await getDriveClient(cred);
  const res = await drive.files.create({
    requestBody: {
      name,
      mimeType: "application/vnd.google-apps.folder",
      parents: parentFolderId ? [parentFolderId] : undefined,
    },
    supportsAllDrives: true,
    fields: "id",
  });
  return res.data.id!;
}

/**
 * Upload a file to Google Drive. Returns file metadata.
 */
export async function uploadFile(
  cred: DriveCredential,
  fileName: string,
  mimeType: string,
  fileBuffer: Buffer,
  parentFolderId?: string
): Promise<{ id: string; name: string; mimeType: string; size: number; webViewLink: string }> {
  const data = await multipartCreate<{
    id?: string;
    name?: string;
    mimeType?: string;
    size?: string;
    webViewLink?: string;
  }>(
    await getDriveAuth(cred),
    { name: fileName, mimeType, parents: parentFolderId ? [parentFolderId] : undefined },
    mimeType,
    fileBuffer,
    "id, name, mimeType, size, webViewLink"
  );

  return {
    id: data.id!,
    name: data.name!,
    mimeType: data.mimeType!,
    size: parseInt(data.size || "0", 10),
    webViewLink: data.webViewLink || "",
  };
}

/** Drive's own document type — what a .docx becomes once Drive converts it. */
const GOOGLE_DOC_MIME_TYPE = "application/vnd.google-apps.document";

/**
 * Whose Google identity a one-off upload runs as.
 *
 * Every other write in this module takes a `DriveCredential`, because every
 * other write goes into a district's Shared Drive as the service account.
 * "Open in Google" is the first write with two possible authors: the district
 * account writing into the meeting's folder, or the signed-in person writing
 * into their own My Drive when the district keeps its files in hosted storage.
 * Rather than a second near-identical upload function per identity, the two
 * clients meet here — which is also what stops the conversion below existing
 * in two copies that could disagree about the mime types.
 */
export type DriveUploadAuth =
  | { kind: "credential"; cred: DriveCredential }
  | { kind: "userToken"; accessToken: string };

async function driveClientForUpload(auth: DriveUploadAuth) {
  return auth.kind === "userToken"
    ? driveClientForUserToken(auth.accessToken)
    : getDriveClient(auth.cred);
}

/**
 * Can `email` open this file, as Drive currently has it shared?
 *
 * Asked about a minutes Doc in someone's personal Drive when a COLLEAGUE opens
 * the page. `drive.file` gives the app sight of that file only under the
 * account that created it, so the question is answered with the owner's token
 * — and it has to be asked at all because sharing happens in Google, where the
 * app never hears about it. Without this the export stays marked unviewable
 * forever and the colleague keeps being told to go ask, long after they were
 * given access.
 *
 * It gates the embedded preview specifically. That is the control that
 * degrades badly when the viewer lacks access — Google renders its own
 * access-denied screen inside our chrome, which reads as our bug. The "Open in
 * Google Docs" link needs no gate: sent to someone without access it lands on
 * Google's request-access flow, which is a better answer than anything we
 * could write.
 */
export async function fileIsVisibleTo(
  auth: DriveUploadAuth,
  fileId: string,
  email: string
): Promise<boolean> {
  const drive = await driveClientForUpload(auth);
  const res = await drive.permissions.list({
    fileId,
    supportsAllDrives: true,
    fields: "permissions(type, emailAddress, domain)",
  });

  const want = email.trim().toLowerCase();
  const domain = want.split("@")[1] ?? "";
  return (res.data.permissions ?? []).some((p) => {
    if (p.type === "anyone") return true;
    if (p.type === "domain") return !!domain && p.domain?.toLowerCase() === domain;
    return p.emailAddress?.toLowerCase() === want;
  });
}

/**
 * Whether `email` can EDIT `fileId`, as far as Drive will say.
 *
 * Three-valued on purpose. A Shared Drive file inherits its access from drive
 * membership, and this app cannot be sure every inherited grant is listed back
 * to it — so "their email is not in the list" is not evidence they lack access;
 * they may reach it through a membership or a domain grant that does not appear
 * here. Only a permission that IS listed, with a role that cannot write,
 * supports saying no.
 *
 *   "editor"  — listed with a role that can write
 *   "viewer"  — listed, but read-only or comment-only
 *   "unknown" — nothing conclusive; callers must not report a problem
 *
 * That asymmetry is the point: this exists to catch the case where someone is
 * demonstrably read-only, without inventing a warning for everyone whose access
 * simply is not visible from here.
 */
export type DriveAccessRole = "editor" | "viewer" | "unknown";

/** Drive roles that permit editing a document's contents. */
const EDIT_ROLES = new Set(["owner", "organizer", "fileOrganizer", "writer"]);

export async function fileAccessRoleFor(
  auth: DriveUploadAuth,
  fileId: string,
  email: string
): Promise<DriveAccessRole> {
  const drive = await driveClientForUpload(auth);
  const res = await drive.permissions.list({
    fileId,
    supportsAllDrives: true,
    fields: "permissions(type, emailAddress, domain, role)",
  });

  const want = email.trim().toLowerCase();
  const domain = want.split("@")[1] ?? "";

  const matches = (res.data.permissions ?? []).filter((p) => {
    if (p.type === "anyone") return true;
    if (p.type === "domain") return !!domain && p.domain?.toLowerCase() === domain;
    return p.emailAddress?.toLowerCase() === want;
  });
  if (matches.length === 0) return "unknown";

  // Most permissive wins — someone named directly as a writer is a writer even
  // if a broader domain grant beside them is read-only.
  return matches.some((p) => EDIT_ROLES.has(p.role ?? "")) ? "editor" : "viewer";
}

/**
 * When the Doc was last edited, or null if Drive will not say.
 *
 * Asked before disconnecting a meeting from its Google Doc, because
 * "disconnect" is a fork rather than an undo: the Doc keeps whatever has been
 * typed into it and the BoardDrive draft reverts to the state it was exported
 * in. Whether that costs anything depends entirely on whether anyone has
 * touched the Doc, and this is the only way to know.
 *
 * Null on any failure. The caller treats "cannot tell" as "assume it changed"
 * and asks for the heavier confirmation, which is the safe direction: an
 * unnecessary warning costs a moment, a missing one costs the edits.
 */
export async function getFileModifiedTime(
  auth: DriveUploadAuth,
  fileId: string
): Promise<string | null> {
  const drive = await driveClientForUpload(auth);
  const res = await drive.files.get({
    fileId,
    supportsAllDrives: true,
    fields: "modifiedTime",
  });
  return res.data.modifiedTime ?? null;
}

/**
 * Undo an `uploadAsGoogleDoc`, under whichever identity made it.
 *
 * Exists for exactly one caller: the minutes export, when the Doc was created
 * but recording it failed. A Doc the app has forgotten is worse than no Doc —
 * the next export makes a second one, which is the duplicate the whole design
 * is built to avoid — so the upload is rolled back rather than left orphaned.
 * Trash rather than permanent delete, for the reason `deleteFile` already
 * gives: a Shared Drive may refuse the harder one, and this is a cleanup path
 * that must not itself become the error.
 */
export async function trashUploadedFile(
  auth: DriveUploadAuth,
  fileId: string
): Promise<void> {
  const drive = await driveClientForUpload(auth);
  await drive.files.update({
    fileId,
    supportsAllDrives: true,
    requestBody: { trashed: true },
  });
}

/**
 * Upload bytes and have Drive IMPORT them as a native Google Doc.
 *
 * The conversion is entirely in the mismatch between the two mime types:
 * `requestBody.mimeType` says what the file should BE once it lands
 * (`application/vnd.google-apps.document`), `media.mimeType` says what is
 * being sent (the .docx). Drive reads that as "convert on import". Set both
 * to the .docx type — which is what `uploadFile` does, correctly, for the
 * attachments it exists for — and you get a .docx sitting in Drive that opens
 * in a viewer, not a document anyone can edit.
 *
 * Deliberately a second function rather than a flag on `uploadFile`: that one
 * returns the stored `mimeType` and `size` its callers record against
 * attachment rows, and neither means anything for a file Drive has just
 * rewritten into its own format.
 */
export async function uploadAsGoogleDoc(
  auth: DriveUploadAuth,
  name: string,
  sourceMimeType: string,
  fileBuffer: Buffer,
  parentFolderId?: string
): Promise<{ id: string; name: string; webViewLink: string }> {
  const data = await multipartCreate<{ id?: string; name?: string; webViewLink?: string }>(
    auth.kind === "userToken" ? userTokenAuth(auth.accessToken) : await getDriveAuth(auth.cred),
    { name, mimeType: GOOGLE_DOC_MIME_TYPE, parents: parentFolderId ? [parentFolderId] : undefined },
    sourceMimeType,
    fileBuffer,
    "id, name, webViewLink"
  );

  const id = data.id!;
  return {
    id,
    name: data.name ?? name,
    // Drive returns webViewLink for everything we can create here; the
    // fallback is the canonical editor URL for the id we were just given, so
    // a missing field cannot store an empty link in minutes_google_docs.
    webViewLink: data.webViewLink || `https://docs.google.com/document/d/${id}/edit`,
  };
}

/**
 * Duplicate a Drive file server-side (no download/re-upload) and place the
 * copy in `parentFolderId`. Used by "Copy item" — the service account
 * already has both the source and destination folders in view, so a native
 * `files.copy` is faster and more faithful than round-tripping the bytes,
 * and it works for Google Workspace file types too.
 */
export async function copyFile(
  cred: DriveCredential,
  fileId: string,
  name: string,
  parentFolderId: string
): Promise<{ id: string; name: string; mimeType: string; size: number }> {
  const drive = await getDriveClient(cred);

  const res = await drive.files.copy({
    fileId,
    supportsAllDrives: true,
    requestBody: { name, parents: [parentFolderId] },
    fields: "id, name, mimeType, size",
  });

  return {
    id: res.data.id!,
    name: res.data.name!,
    mimeType: res.data.mimeType!,
    size: parseInt(res.data.size || "0", 10),
  };
}

/**
 * Create a resumable upload session for the browser to upload directly to Drive.
 *
 * Used for files that exceed the serverless request-body cap (audio recordings).
 * The browser PUTs the file content straight to the returned session URI —
 * Google's upload endpoint supports CORS for this pattern, but only when the
 * session-creating request below echoes the browser's `Origin`. Google binds
 * the resumable session to that origin and then returns the matching
 * `Access-Control-Allow-Origin` header on the PUT (and its preflight); omit it
 * and the browser blocks the PUT response even though Google returns 200.
 * The bytes never traverse our server. Sessions are short-lived (Drive expires
 * them after about a week, but in practice the upload finishes within minutes).
 */
export async function createResumableUploadSession(
  cred: DriveCredential,
  fileName: string,
  mimeType: string,
  parentFolderId: string,
  origin?: string,
  contentLength?: number
): Promise<{ sessionUri: string }> {
  const auth = await getDriveAuthFor(cred);
  if (!auth) throw new Error("Google Drive is not configured — set googleServiceAccountKey in Admin → Settings");
  const client = await auth.getClient();
  const accessToken = (await client.getAccessToken()).token;
  if (!accessToken) throw new Error("Failed to obtain Drive access token");

  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json; charset=UTF-8",
    "X-Upload-Content-Type": mimeType,
  };
  // Binds the session to the browser's origin so Google returns CORS headers
  // on the direct PUT. Without this the browser-side upload is blocked.
  if (origin) headers.Origin = origin;
  // When set, Google enforces the declared size on the PUT — a client can't
  // mint a session for a small file and then stream something larger.
  if (contentLength !== undefined) {
    headers["X-Upload-Content-Length"] = String(contentLength);
  }

  const res = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true",
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: fileName,
        mimeType,
        parents: [parentFolderId],
      }),
    }
  );
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Drive resumable session create failed: ${res.status} ${body}`);
  }
  const sessionUri = res.headers.get("location");
  if (!sessionUri) throw new Error("Drive did not return a resumable session Location header");
  return { sessionUri: withSupportsAllDrivesOnResumableUri(sessionUri) };
}

const RESUMABLE_UPLOAD_SESSION_RE =
  /^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\//;

/** Shared-drive uploads require supportsAllDrives on every request to the session URI. */
export function withSupportsAllDrivesOnResumableUri(sessionUri: string): string {
  const url = new URL(sessionUri);
  url.searchParams.set("supportsAllDrives", "true");
  return url.toString();
}

function escapeDriveQueryString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

async function parseDriveFileIdFromResponse(res: Response): Promise<string | null> {
  const location = res.headers.get("Location");
  if (location) {
    const match = location.match(/\/files\/([a-zA-Z0-9_-]+)/);
    if (match?.[1]) return match[1];
  }

  const text = (await res.text()).trim();
  if (!text) return null;
  try {
    const data = JSON.parse(text) as { id?: string };
    return typeof data.id === "string" && data.id.length > 0 ? data.id : null;
  } catch {
    return null;
  }
}

/**
 * Find a file by name in a folder. Used as a fallback when the resumable
 * session status query does not return metadata after a browser-side PUT.
 */
export async function findDriveFileInFolder(
  cred: DriveCredential,
  parentFolderId: string,
  fileName: string,
  expectedSize?: number
): Promise<string | null> {
  const drive = await getDriveClient(cred);
  const res = await drive.files.list({
    q: `'${parentFolderId}' in parents and name = '${escapeDriveQueryString(fileName)}' and trashed = false`,
    fields: "files(id, size, createdTime)",
    orderBy: "createdTime desc",
    pageSize: 10,
    corpora: "allDrives",
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });

  const files = res.data.files ?? [];
  if (expectedSize && expectedSize > 0) {
    const sized = files.find((f) => parseInt(f.size || "0", 10) === expectedSize);
    if (sized?.id) return sized.id;
  }
  return files[0]?.id ?? null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolve the new file id after the browser has finished PUTing to a resumable
 * session. The browser often cannot read Google's completion response (CORS),
 * so registration passes the session URI back for a server-side status query.
 */
export async function resolveResumableUploadFileId(
  cred: DriveCredential,
  sessionUri: string,
  fileSize?: number,
  parentFolderId?: string,
  fileName?: string
): Promise<string> {
  if (!RESUMABLE_UPLOAD_SESSION_RE.test(sessionUri)) {
    throw new Error("Invalid resumable upload session URI");
  }

  const uri = withSupportsAllDrivesOnResumableUri(sessionUri);
  const auth = await getDriveAuthFor(cred);
  if (!auth) throw new Error("Google Drive is not configured");
  const client = await auth.getClient();
  const accessToken = (await client.getAccessToken()).token;
  if (!accessToken) throw new Error("Failed to obtain Drive access token");

  const contentRange =
    typeof fileSize === "number" && fileSize > 0 ? `bytes */${fileSize}` : "*/*";

  const delaysMs = [0, 400, 900, 1800, 3000];
  let lastError: Error | undefined;

  for (const delay of delaysMs) {
    if (delay > 0) await sleep(delay);

    const res = await fetch(uri, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Range": contentRange,
      },
    });

    if (res.status === 308) {
      lastError = new Error("Drive upload is not complete yet");
      continue;
    }

    if (res.ok) {
      const id = await parseDriveFileIdFromResponse(res);
      if (id) return id;
      lastError = new Error("Drive did not return a file id for the completed upload");
      continue;
    }

    const body = await res.text().catch(() => "");
    lastError = new Error(`Drive upload status query failed: ${res.status} ${body}`);
    if (res.status >= 500) continue;
    break;
  }

  if (parentFolderId && fileName) {
    const id = await findDriveFileInFolder(cred, parentFolderId, fileName, fileSize);
    if (id) return id;
  }

  throw lastError ?? new Error("Could not resolve uploaded Drive file id");
}

/**
 * Replace a Drive file's content in place, keeping its id (and any links to
 * it) stable. Used when server-side processing (e.g. PDF rotation
 * normalization) changes bytes that were already uploaded directly to Drive.
 */
export async function updateFileContent(
  cred: DriveCredential,
  fileId: string,
  mimeType: string,
  fileBuffer: Buffer
): Promise<void> {
  const drive = await getDriveClient(cred);
  await drive.files.update({
    fileId,
    supportsAllDrives: true,
    // The Buffer itself, not a stream: a media-only upload passes the body
    // straight to fetch, and a Buffer goes out with its Content-Length (see
    // `multipartCreate` for what a lengthless stream did under Node 26).
    media: {
      mimeType,
      body: fileBuffer,
    },
    fields: "id, size",
  });
}


/**
 * Rename a file in Google Drive.
 */
export async function renameFile(cred: DriveCredential, fileId: string, newName: string): Promise<void> {
  const drive = await getDriveClient(cred);
  await drive.files.update({
    fileId,
    supportsAllDrives: true,
    requestBody: { name: newName },
  });
}

// setFilePublic() used to live here — it granted `anyone: reader` on a Drive
// file and was only ever called by the Drive folder import, which is gone.
// Deliberately not reinstated: the platform service account is a member of
// every district's Shared Drive, so a helper that publishes an arbitrary file
// id to the open web is a cross-tenant hazard with no remaining caller. Files
// reach viewers through /api/attachments/[id]/file, which streams them under
// the app's own authorization checks rather than making them world-readable.

/**
 * Get file metadata from Drive. Includes `parents`, so a caller that needs to
 * check a file's folder and read its size or link can do both in one call, and
 * `md5Checksum` (binary files only), so a caller holding bytes it was told are
 * this file can check that claim without downloading it.
 */
export async function getFileMetadata(cred: DriveCredential, fileId: string) {
  const drive = await getDriveClient(cred);
  const res = await drive.files.get({
    fileId,
    supportsAllDrives: true,
    fields:
      "id, name, mimeType, size, md5Checksum, webViewLink, thumbnailLink, iconLink, driveId, parents",
  });
  return res.data;
}

/**
 * Whether a file we recorded an id for is really there to be served: present,
 * not in the trash, and not empty. For links sent outside the app (the Notify
 * Board email), where a stored id is a claim rather than proof — regenerating
 * podcast audio trashes the old file before the new id is written, and
 * `deleteFile` falls back to trashing, which `files.get` still answers for.
 *
 * False for a 404 (gone, or not visible to this credential); any other failure
 * is thrown, so a Drive outage is not reported as a missing file.
 */
export async function driveFileIsLive(cred: DriveCredential, fileId: string): Promise<boolean> {
  const drive = await getDriveClient(cred);
  try {
    const res = await drive.files.get({
      fileId,
      supportsAllDrives: true,
      fields: "id, trashed, size",
    });
    return !res.data.trashed && Number(res.data.size ?? 0) > 0;
  } catch (e) {
    if (statusOf(e) === 404) return false;
    throw e;
  }
}

/**
 * Make one cheap authenticated Drive call so this server instance holds a
 * minted access token and an open connection to Google before a real upload
 * needs them. On a federated deployment the token alone is two round trips
 * (STS, then generateAccessToken). Reads nothing about any file.
 */
export async function warmDriveClient(cred: DriveCredential): Promise<void> {
  const drive = await getDriveClient(cred);
  await drive.about.get({ fields: "kind" });
}

/**
 * Return a file's parent folder ids. Used to verify a Drive file id submitted
 * by a client actually belongs to a folder we expect — for example, that an
 * audio file referenced by a tenant SUPERUSER lives inside the meeting's draft
 * folder, not somewhere else readable by the platform service account.
 */
export async function getFileParents(cred: DriveCredential, fileId: string): Promise<string[]> {
  const drive = await getDriveClient(cred);
  const res = await drive.files.get({
    fileId,
    supportsAllDrives: true,
    fields: "parents",
  });
  return res.data.parents ?? [];
}

/**
 * A Drive client authenticated as the CALLER's own account (a bare OAuth
 * access token) rather than any stored `DriveCredential`. Used by
 * `shareFolderAsUser`, which runs under `drive.file` scope, granted at
 * sign-in, which only covers files the admin's own Google account created or
 * opened through the Picker. Deliberately not built on
 * `getDriveClient`/`DriveCredential`: there is no stored credential here,
 * just the caller's token for one request, so it bypasses that abstraction
 * rather than stretching it to cover a shape it isn't meant for.
 */
function userTokenAuth(accessToken: string) {
  const auth = new googleAuth.OAuth2();
  auth.setCredentials({ access_token: accessToken });
  return auth;
}

function driveClientForUserToken(accessToken: string) {
  return driveApi({ version: "v3", auth: userTokenAuth(accessToken), fetchImplementation: platformFetch });
}

/**
 * Share a file with `email`, using the CALLER's own Drive access token rather
 * than a service account.
 *
 * This is what lets the settings UI share a newly picked folder with the
 * service account automatically instead of asking the admin to do it by hand
 * in Drive: sign-in already grants `drive.file` scope, which covers granting
 * permissions on an item the admin opened through the Picker — no new
 * consent screen and no Google app-verification needed, unlike adding a
 * member to the enclosing Shared Drive itself (a different, broader
 * operation this function does not attempt).
 *
 * Reliable only for a folder with no pre-existing children the app was never
 * granted access to. A folder that already has content in it will 403 here
 * ("has not granted the app write access to the child file... which would be
 * affected by the operation on the parent"), which is why the setup flow
 * (`DriveFolderSetupModal` → POST /api/drive/share-folder) has the admin create
 * a fresh folder in the Picker rather than sharing an existing pick.
 *
 * `role: "fileOrganizer"` is the Drive API name for what Drive's own UI calls
 * Content Manager — matches what every existing manual-share instruction in
 * this app already asks admins to grant by hand.
 *
 * `granteeType` must match what the address actually is. Drive resolves a
 * permission's `emailAddress` **as the declared type**, so a Google Group
 * passed as `"user"` resolves to nothing and comes back as the 400 in
 * `isUnknownRecipientError` — not as a type error. That is the shape this
 * grant took for every district on a Workspace share group
 * (`{slug}@share.boarddrive.com`, see workspace-groups.ts): the address was
 * correct, the type said user, and Drive answered that no Google account is
 * associated with it. Callers get the type from `driveShareGranteeFor`, which
 * knows which of the two records the address came from.
 */
export async function shareFolderAsUser(
  accessToken: string,
  fileId: string,
  email: string,
  granteeType: ShareGranteeType = "user"
): Promise<void> {
  const drive = driveClientForUserToken(accessToken);
  const grant = (type: ShareGranteeType) =>
    drive.permissions.create({
      fileId,
      supportsAllDrives: true,
      sendNotificationEmail: false,
      requestBody: { type, role: "fileOrganizer", emailAddress: email },
    });

  try {
    await grant(granteeType);
  } catch (e) {
    // The one thing this call can have wrong that a caller cannot see: what
    // kind of thing the address is. `driveShareGranteeFor` answers that from
    // our own records for the two addresses we mint, but `DRIVE_SHARE_EMAIL`
    // is an env-configured address of unknown kind, and an operator who
    // points it at a group would otherwise get an unexplained refusal on
    // every district still on the fallback. One retry with the other type
    // costs a single call on an already-failing path, and only ever on the
    // error that means exactly "this address is not that kind of thing".
    if (!isUnknownRecipientError(e)) throw e;
    await grant(granteeType === "group" ? "user" : "group");
  }
}

/**
 * Can this person create a file in `folderId`, under their own token?
 *
 * Asked before a minutes export lands in a folder the person picked in their
 * own Drive. The id comes from the browser (the Picker, or one remembered from
 * an earlier pick), so it is checked here rather than trusted: under
 * `drive.file` a folder is visible only if the person picked it through the
 * Picker at some point, and a stale id from another account or a trashed
 * folder must fail before the export, not as a half-made Doc.
 *
 * "missing" covers both 404 and 403 — Drive answers either for a folder this
 * app was never shown, and the remedy is the same: pick it again.
 */
export type UserFolderCheck =
  | { ok: true; name: string }
  | { ok: false; reason: "missing" | "not-folder" | "read-only" };

export async function checkUserFolderForUpload(
  accessToken: string,
  folderId: string
): Promise<UserFolderCheck> {
  const drive = driveClientForUserToken(accessToken);
  try {
    const res = await drive.files.get({
      fileId: folderId,
      supportsAllDrives: true,
      fields: "id, name, mimeType, trashed, capabilities(canAddChildren)",
    });
    const f = res.data;
    if (f.trashed) return { ok: false, reason: "missing" };
    if (f.mimeType !== "application/vnd.google-apps.folder") return { ok: false, reason: "not-folder" };
    if (f.capabilities?.canAddChildren === false) return { ok: false, reason: "read-only" };
    return { ok: true, name: f.name ?? "" };
  } catch (e) {
    const status = statusOf(e);
    if (status === 404 || status === 403) return { ok: false, reason: "missing" };
    throw e;
  }
}

/**
 * Give `email` access to a file this person's token created.
 *
 * `drive.file` covers managing permissions on a file the app made for this
 * user, so no further consent is needed. Notification is off: the people
 * granted here are colleagues and the district's own service account, and
 * an email per export would be noise. Same group/user retry as
 * `shareFolderAsUser`, for the same reason — the kind of the district's share
 * address is not always known.
 */
export async function grantFileAccessAsUser(
  accessToken: string,
  fileId: string,
  email: string,
  role: "reader" | "writer",
  granteeType: ShareGranteeType = "user"
): Promise<void> {
  const drive = driveClientForUserToken(accessToken);
  const grant = (type: ShareGranteeType) =>
    drive.permissions.create({
      fileId,
      supportsAllDrives: true,
      sendNotificationEmail: false,
      requestBody: { type, role, emailAddress: email },
    });
  try {
    await grant(granteeType);
  } catch (e) {
    if (!isUnknownRecipientError(e)) throw e;
    // When the retry fails too, the address really has no Google account,
    // and the retry's own refusal ("not applicable for the given permission
    // type") would hide that. Report the first refusal, which says why.
    await grant(granteeType === "group" ? "user" : "group").catch(() => {
      throw e;
    });
  }
}

/**
 * Force a token exchange for `cred` and confirm Google accepts it.
 *
 * `files.list` with no query is the cheapest call that proves the CREDENTIAL
 * works rather than proving anything about a district's Drive: a service
 * account with no Shared Drive membership at all still answers it (with its
 * own empty My Drive), so a failure here is authentication, never access.
 *
 * That distinction is the point. A key IAM has just issued is not usable the
 * instant it is handed over — it fails at token exchange with
 * `invalid_grant: Invalid JWT Signature` — and a freshly provisioned district
 * would otherwise carry that failure into the next setup step, where it reads
 * as "we can't open that folder" and sends the admin chasing a sharing
 * problem that does not exist.
 */
export async function pingCredential(cred: DriveCredential): Promise<void> {
  const drive = await getDriveClient(cred);
  await drive.files.list({ pageSize: 1, fields: "files(id)" });
}

/** Dig a Drive API error message out of the shapes googleapis throws. */
function messageOf(e: unknown): string {
  const err = e as {
    message?: string;
    errors?: { message?: string }[];
    response?: { data?: { error?: { message?: string } } };
  };
  return [
    err?.message,
    err?.errors?.[0]?.message,
    err?.response?.data?.error?.message,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Does this `shareFolderAsUser` rejection mean "that folder already has content"?
 *
 * Worth telling apart because the two 403s here ask for opposite things. A
 * populated folder needs a DIFFERENT folder; a folder the admin cannot grant on
 * needs a manual share by someone who can. Answering the first with the second
 * is what the setup modal used to do — it swallowed every share failure and let
 * the flow continue, so an admin who picked a folder with files in it was told,
 * two steps later, to go add the service account to their Shared Drive by hand.
 *
 * There is no cheaper signal. `drive.file` covers the folder the admin opened
 * through the Picker but NOT the children inside it, so listing them to count
 * them comes back empty whether the folder is empty or not. Drive only reveals
 * the children when asked to change permissions on their parent, which is
 * exactly what the share attempt does — hence classifying its error rather
 * than probing first.
 *
 * Matched on the message because Drive gives both cases the same status. The
 * fragments are Drive's own wording ("...has not granted the app write access
 * to the child file... which would be affected by the operation on the
 * parent"). A wording change costs us the specific message, not correctness:
 * an unmatched 403 falls back to the manual-share advice, which is where this
 * path led before.
 */
export function isPopulatedFolderError(e: unknown): boolean {
  if (statusOf(e) !== 403) return false;
  const message = messageOf(e).toLowerCase();
  return message.includes("child") || message.includes("has not granted the app");
}

/**
 * Does this rejection mean "Drive could not resolve that address"?
 *
 * Drive's wording is about a missing Google account and its suggested remedy
 * is the sharing dialog's **Notify people** box:
 *
 *   "You are trying to invite x@example.com. Since there is no Google account
 *    associated with this email address, you must check the 'Notify people'
 *    box to invite this recipient."
 *
 * Both halves are misleading here. Turning notification on would create a
 * pending invite for an address Drive still cannot resolve — the service
 * account behind the group would gain nothing, and the setup flow would fail
 * one step later at the folder probe instead, with no clue left as to why. The
 * real causes are that the address is not the `type` we declared it to be (see
 * `shareFolderAsUser`), or that it genuinely does not exist. So this is a
 * classifier for the one retry that can fix it, and never a signal to notify.
 */
export function isUnknownRecipientError(e: unknown): boolean {
  if (statusOf(e) !== 400) return false;
  const message = messageOf(e).toLowerCase();
  return message.includes("no google account associated");
}

/**
 * Resolve any Drive ID to the Shared Drive that contains it.
 *
 * Accepts either a Shared Drive ID or the ID of a folder living inside one,
 * and returns the enclosing Shared Drive's ID. Returns null when the ID isn't
 * in a Shared Drive the service account can see — that includes My Drive
 * folders, which the SA can't write to anyway, and drives it hasn't been added
 * to yet.
 *
 * Drive-claim checks key on this, not on the ID the admin supplied: claiming a
 * drive has to cover every folder inside it, or the guard is trivially skipped
 * by pointing one level deeper.
 */
export async function resolveSharedDriveId(cred: DriveCredential, id: string): Promise<string | null> {
  // Unchanged contract: a missing credential throws (getDriveClient runs before
  // either probe), every Drive-side failure collapses to null. Callers like
  // `drive-scope.ts` use this as a guard and must fail closed on an unreachable
  // Drive. Anything that needs to TELL those failures apart — to say something
  // useful to an admin — wants `describeDriveLocation` instead.
  const drive = await getDriveClient(cred);
  try {
    const location = await probeLocation(drive, id);
    return location.state === "shared-drive" ? location.sharedDriveId : null;
  } catch {
    return null;
  }
}

/** Where a Drive id sits, as far as `cred` can tell. */
export type DriveLocation =
  | { state: "shared-drive"; sharedDriveId: string }
  | { state: "my-drive" }
  | { state: "not-visible" };

function statusOf(e: unknown): number | undefined {
  return (
    (e as { code?: number })?.code ??
    (e as { response?: { status?: number } })?.response?.status
  );
}

/**
 * How long to retry a location check that fails before Drive is ever reached —
 * at token exchange, not at the Drive API.
 *
 * Mirrors `NEW_KEY_RETRY_DELAYS_MS` in tenant-drive-probe.ts, which absorbs the
 * same propagation delay one step earlier, right after a tenant's service
 * account is minted or newly granted access. That budget is not always enough
 * on its own: a `roles/iam.workloadIdentityUser` binding granted moments ago
 * can still be unpropagated by the time this runs, seconds later, from
 * `PUT /api/settings`. Unlike a Drive-side "not shared with us" refusal (a 403
 * or 404 from `drive.files.get`, handled below as `not-visible` without ever
 * throwing), a token-exchange failure happens before either Drive call in
 * `probeLocation` is even made, so it has to be caught and waited out here
 * instead.
 */
const LOCATION_RETRY_DELAYS_MS = [2000, 3000, 5000, 8000, 8000, 9000];

/**
 * Same failure shape `tenant-drive-probe.ts`'s `looksUnpublished` waits out:
 * a credential IAM has not finished propagating is refused at token exchange —
 * `iamcredentials.generateAccessToken` denying `iam.serviceAccounts.getAccessToken`
 * for a federated account, or `oauth2.googleapis.com/token` answering
 * `invalid_grant: Invalid JWT Signature` for a freshly minted key — before any
 * Drive API call runs.
 */
function looksUnpropagated(e: unknown): boolean {
  const status = statusOf(e);
  if (status === 401 || status === 403) return true;
  const message = e instanceof Error ? e.message : String(e);
  return /invalid_grant|Invalid JWT Signature/i.test(message);
}

/**
 * The same probe as `resolveSharedDriveId`, without collapsing every negative
 * answer into null.
 *
 * Null is the right shape for a guard and the wrong one for an error message:
 * "this credential cannot see the folder" and "this folder is in My Drive" call
 * for opposite advice, and the settings page was giving the second answer to
 * the first question — telling admins to move a folder that was already in a
 * Shared Drive the service account simply hadn't been added to. That mix-up
 * became the common case once the folder could be picked in one click, before
 * anyone had shared anything.
 *
 * Transient failures throw rather than joining either bucket. An unreachable
 * Drive must not read as a misconfigured folder.
 */
export async function describeDriveLocation(
  cred: DriveCredential,
  id: string
): Promise<DriveLocation> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await probeLocation(await getDriveClient(cred), id);
    } catch (e) {
      if (!looksUnpropagated(e) || attempt >= LOCATION_RETRY_DELAYS_MS.length) throw e;
      console.warn(
        `[drive] location check for ${id} not accepted yet (${
          e instanceof Error ? e.message : e
        }); retrying (attempt ${attempt + 1} of ${LOCATION_RETRY_DELAYS_MS.length})`
      );
      await sleep(LOCATION_RETRY_DELAYS_MS[attempt]);
    }
  }
}

async function probeLocation(
  drive: Awaited<ReturnType<typeof getDriveClient>>,
  id: string
): Promise<DriveLocation> {
  // Succeeds only when `id` is a Shared Drive this credential is a member of.
  try {
    const res = await drive.drives.get({ driveId: id, fields: "id" });
    if (res.data.id) return { state: "shared-drive", sharedDriveId: res.data.id };
  } catch (e) {
    // 404 covers both "not a Shared Drive id" and "not a member yet"; the file
    // probe below tells those apart. Anything else is a real failure.
    if (statusOf(e) !== 404) throw e;
  }

  try {
    const res = await drive.files.get({
      fileId: id,
      fields: "id, driveId",
      supportsAllDrives: true,
    });
    const driveId = (res.data as { driveId?: string }).driveId;
    // Items in a Shared Drive carry driveId; My Drive items don't.
    return driveId ? { state: "shared-drive", sharedDriveId: driveId } : { state: "my-drive" };
  } catch (e) {
    const status = statusOf(e);
    // Drive answers 404 for items you have no access to, so this is "we can't
    // see it" rather than "it doesn't exist" — most often a Shared Drive nobody
    // has added the service account to yet.
    if (status === 404 || status === 403) return { state: "not-visible" };
    throw e;
  }
}

/**
 * Download file content as a buffer.
 */
export async function downloadFile(cred: DriveCredential, fileId: string): Promise<Buffer> {
  const drive = await getDriveClient(cred);
  const res = await drive.files.get(
    { fileId, alt: "media", supportsAllDrives: true },
    { responseType: "arraybuffer" }
  );
  return Buffer.from(res.data as ArrayBuffer);
}


/**
 * gaxios `responseType: "stream"` shape depends on the fetch adapter:
 * platform `fetch` (undici) yields a Web ReadableStream; node-fetch yielded a
 * Node Readable. We always hand callers a Web stream so NextResponse can take
 * it directly — `Readable.toWeb` throws if the value is already a Web stream.
 */
function asWebReadableStream(data: unknown): ReadableStream {
  if (typeof ReadableStream !== "undefined" && data instanceof ReadableStream) {
    return data;
  }
  if (data instanceof Readable) {
    return Readable.toWeb(data) as ReadableStream;
  }
  throw new TypeError(
    `Expected a stream from Drive; received ${Object.prototype.toString.call(data)}`
  );
}

/**
 * Stream file content directly from Drive without buffering.
 * Returns a Web ReadableStream and any content-length Drive provides.
 * Use this for serving files to the browser; use downloadFile() when you need
 * the full buffer (e.g. AI text extraction).
 *
 * When `range` is set, forwards a `Range` header to Drive and returns a
 * partial stream suitable for HTTP 206 responses.
 */
export async function downloadFileStream(
  cred: DriveCredential,
  fileId: string,
  range?: { start: number; end: number }
): Promise<{
  stream: ReadableStream;
  contentLength: string | null;
  contentType: string | null;
  contentRange: string | null;
}> {
  const drive = await getDriveClient(cred);
  const requestHeaders =
    range !== undefined
      ? { Range: `bytes=${range.start}-${range.end}` }
      : undefined;
  const res = await drive.files.get(
    { fileId, alt: "media", supportsAllDrives: true },
    { responseType: "stream", headers: requestHeaders }
  );
  const hdrs = res.headers as Record<string, string>;
  return {
    stream: asWebReadableStream(res.data),
    contentLength: hdrs["content-length"] ?? null,
    contentType: hdrs["content-type"] ?? null,
    contentRange: hdrs["content-range"] ?? null,
  };
}

/**
 * Stream a Google Workspace file exported as PDF without buffering.
 * Suits serving to the browser; buffer the stream if a caller ever needs the
 * whole PDF in memory.
 */
export async function exportFileAsPdfStream(cred: DriveCredential, fileId: string): Promise<{
  stream: ReadableStream;
  contentLength: string | null;
}> {
  const drive = await getDriveClient(cred);
  const res = await drive.files.export(
    { fileId, mimeType: "application/pdf" },
    { responseType: "stream" }
  );
  return {
    stream: asWebReadableStream(res.data),
    contentLength: null,
  };
}

/**
 * Export a Google Workspace file to a concrete format, as a buffer.
 *
 * A Docs/Sheets/Slides file has no bytes to download — `alt=media` refuses it —
 * so any path that needs real bytes for one has to name the format it wants.
 * Used by the Drive → hosted migration, where the destination is an object
 * store that can only hold a fixed snapshot of a living Google document.
 *
 * Google caps exports at 10 MB; a larger document fails here rather than
 * producing a truncated file.
 */
export async function exportFile(
  cred: DriveCredential,
  fileId: string,
  mimeType: string
): Promise<Buffer> {
  const drive = await getDriveClient(cred);
  const res = await drive.files.export(
    { fileId, mimeType },
    { responseType: "arraybuffer" }
  );
  return Buffer.from(res.data as ArrayBuffer);
}

/**
 * Render an uploaded Office file (.docx/.xlsx/.pptx and the legacy formats) as
 * a PDF, under the district's credential, so it can be previewed by people who
 * have no Drive access of their own.
 *
 * Drive only exports its own native types, so the file is first copied AS a
 * Google type (the conversion is in `requestBody.mimeType`), the copy exported,
 * and the copy removed. The copy inherits the source's parent — the meeting's
 * folder in the district's Shared Drive — because a service account has no
 * storage of its own to put it in. `deleteFile` may only manage to trash it,
 * in which case the Shared Drive's trash empties it after 30 days.
 */
export async function exportOfficeFileAsPdf(
  cred: DriveCredential,
  fileId: string,
  mimeType: string
): Promise<Buffer> {
  const target = OFFICE_GOOGLE_IMPORT_TYPES[mimeType.split(";")[0].trim().toLowerCase()];
  if (!target) throw new Error(`Not a convertible Office type: ${mimeType}`);

  const drive = await getDriveClient(cred);
  const copy = await drive.files.copy({
    fileId,
    supportsAllDrives: true,
    requestBody: { name: `BoardDrive preview (temporary) ${fileId}`, mimeType: target },
    fields: "id",
  });
  const copyId = copy.data.id!;
  try {
    return await exportFile(cred, copyId, "application/pdf");
  } finally {
    await deleteFile(cred, copyId).catch((err) =>
      console.error("[drive] could not remove a temporary preview copy:", err)
    );
  }
}

/**
 * Export a Google Workspace file (Docs) as plain text.
 *
 * Takes a `DriveUploadAuth` rather than a bare credential because the minutes
 * export can land in a Shared Drive (the district's service account) or in one
 * person's My Drive under `drive.file` (their own token), and reading the
 * record back has to work under whichever identity made it.
 */
export async function exportFileAsText(
  auth: DriveUploadAuth,
  fileId: string
): Promise<Buffer> {
  const drive = await driveClientForUpload(auth);
  const res = await drive.files.export(
    { fileId, mimeType: "text/plain" },
    { responseType: "arraybuffer" }
  );
  return Buffer.from(res.data as ArrayBuffer);
}

/**
 * List files and subfolders in a Google Drive folder.
 */
export async function listFiles(
  cred: DriveCredential,
  folderId: string
): Promise<
  { id: string; name: string; mimeType: string; size: number; webViewLink: string }[]
> {
  const drive = await getDriveClient(cred);
  const results: { id: string; name: string; mimeType: string; size: number; webViewLink: string }[] = [];
  let pageToken: string | undefined;

  do {
    const res = await drive.files.list({
      q: `'${folderId}' in parents and trashed = false`,
      fields: "nextPageToken, files(id, name, mimeType, size, webViewLink)",
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      pageSize: 100,
      pageToken,
    });

    for (const f of res.data.files || []) {
      results.push({
        id: f.id!,
        name: f.name!,
        mimeType: f.mimeType!,
        size: parseInt(f.size || "0", 10),
        webViewLink: f.webViewLink || "",
      });
    }

    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken);

  return results;
}

/**
 * Somewhere a district has shared with us: a whole Shared Drive, or one folder.
 *
 * `kind` is what the caller does next, not decoration — a `drive` needs an
 * agendas folder made inside it, a `folder` already IS the destination.
 */
export interface DriveScanCandidate {
  id: string;
  name: string;
  kind: "drive" | "folder";
}

/**
 * What this credential can currently see in Drive.
 *
 * The scan half of share-and-scan: the admin adds this district's share
 * address to their Shared Drive in Drive's own UI, and this is how the app
 * finds out, instead of routing the grant through the admin's own `drive.file`
 * token the way the Picker flow has to.
 *
 * Two queries because Drive exposes the two grants differently — membership on
 * a Shared Drive is `drives.list`, while a single folder shared directly is an
 * ordinary file under `sharedWithMe`. An admin will do one or the other and no
 * instruction reliably makes them do the same one, so both are scanned and
 * normalised to one shape.
 *
 * **Never call this on PLATFORM_DRIVE.** It answers "what has been shared with
 * this credential", and the platform account is a member of every district's
 * Shared Drive — so on that credential the answer is every district's drives,
 * handed to whichever district happens to be running setup. The caller gate
 * lives in `GET /api/admin/drive/setup/scan`, which refuses anything but a
 * district's own account; this note is here because the hazard belongs to the
 * function, not to the one route that currently calls it.
 */
export async function scanSharedWithCredential(
  cred: DriveCredential
): Promise<DriveScanCandidate[]> {
  if (cred.kind !== "tenant") {
    throw new Error(
      "scanSharedWithCredential refuses the platform credential: its results would span every district"
    );
  }
  const drive = await getDriveClient(cred);
  const found: DriveScanCandidate[] = [];

  const drives = await drive.drives.list({ pageSize: 100, fields: "drives(id, name)" });
  for (const d of drives.data.drives ?? []) {
    if (d.id) found.push({ id: d.id, name: d.name || "Shared drive", kind: "drive" });
  }

  // Best-effort, and deliberately after the drives: a district that shared one
  // folder instead of the whole drive still has to be findable, but this query
  // failing must not throw away the memberships already collected above.
  try {
    const folders = await drive.files.list({
      q: "mimeType = 'application/vnd.google-apps.folder' and sharedWithMe and trashed = false",
      fields: "files(id, name)",
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      pageSize: 100,
    });
    for (const f of folders.data.files ?? []) {
      if (f.id && !found.some((c) => c.id === f.id)) {
        found.push({ id: f.id, name: f.name || "Folder", kind: "folder" });
      }
    }
  } catch (e) {
    console.error("[drive] shared-folder scan failed; reporting drives only:", e);
  }

  return found;
}

/**
 * Delete (trash) a file from Drive.
 * Uses trash instead of permanent delete for Shared Drive compatibility
 * (content managers can trash but not permanently delete).
 */
export async function deleteFile(cred: DriveCredential, fileId: string): Promise<void> {
  const drive = await getDriveClient(cred);
  try {
    await drive.files.delete({ fileId, supportsAllDrives: true });
  } catch {
    // Permanent delete may fail on Shared Drives — fall back to trash
    await drive.files.update({
      fileId,
      supportsAllDrives: true,
      requestBody: { trashed: true },
    });
  }
}


/**
 * In-flight subfolder lookups. The lookup-then-create below isn't atomic, so two
 * concurrent callers (e.g. a minutes upload and board-summary generation firing
 * together) would each find nothing and each create the folder, leaving
 * duplicate "Records" folders. Sharing the promise collapses concurrent
 * same-process calls into one.
 *
 * Keyed by credential as well as folder: the shared promise carries whatever
 * outcome the FIRST caller's credential produced, so a credential that cannot
 * reach the folder would otherwise hand its failure to one that can (and vice
 * versa). Folder ids are globally unique, so this only ever splits a cache
 * entry that should have been split anyway.
 */
const subfolderInFlight = new Map<string, Promise<string>>();

function credKey(cred: DriveCredential): string {
  return cred.kind === "platform" ? "platform" : `tenant:${cred.tenantId}`;
}

/**
 * Find or create a subfolder by name inside a parent folder.
 * Returns the existing folder ID if found, otherwise creates and returns a new one.
 *
 * Exported for the share-and-scan setup flow, which uses it against a Shared
 * Drive's root (a drive id is usable as a parent id) to make the district's
 * agendas folder. Re-running setup then finds that folder instead of stacking
 * a second one beside it, which is the same idempotence the meeting-records
 * callers below rely on.
 */
export async function getOrCreateSubfolder(cred: DriveCredential, name: string, parentFolderId: string): Promise<string> {
  const key = `${credKey(cred)}/${parentFolderId}/${name}`;
  const existing = subfolderInFlight.get(key);
  if (existing) return existing;

  const work = (async () => {
    const drive = await getDriveClient(cred);
    const res = await drive.files.list({
      q: `'${parentFolderId}' in parents and name = '${name}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
      fields: "files(id)",
      // Search across shared drives, not just the service account's My Drive.
      // Without corpora the default "user" corpus misses folders that live in a
      // Shared Drive, so the lookup returned nothing and fell through to
      // createFolder — producing a duplicate (e.g. a brand-new "Records" folder
      // on every minutes upload) instead of reusing the existing one.
      corpora: "allDrives",
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      // Oldest-first so that if duplicates already exist we reuse the same one
      // every time rather than picking arbitrarily.
      orderBy: "createdTime",
      pageSize: 1,
    });
    if (res.data.files?.[0]?.id) return res.data.files[0].id;
    return createFolder(cred, name, parentFolderId);
  })();

  subfolderInFlight.set(key, work);
  try {
    return await work;
  } finally {
    subfolderInFlight.delete(key);
  }
}


/**
 * Create the per-meeting folder for a DRAFT meeting under the configured
 * Drive root, nested inside a year subfolder (e.g. root/2026/Draft - ...).
 * Named with the "Draft - " prefix so it's visually distinct from published
 * meetings; the prefix is dropped on publish via a rename.
 * Saves the folder ID to meetings.driveFolderId and returns it.
 *
 * Reads driveRootFolderId from the current tenant — without a tenant scope,
 * the tenant's Shared Drive would be invisible and folders would silently
 * land in the service account's My Drive where uploads fail with a quota
 * error.
 *
 * Fails closed when no root folder is configured, rather than passing
 * `parentFolderId: undefined` to `createFolder` — that used to create the
 * folder at the top of the service account's own Drive, which every other
 * unconfigured tenant's meetings also landed in (the platform account is a
 * member of every district's Shared Drive it has not yet been removed from, so
 * that shared location was reachable — and browsable — by any of them). A
 * tenant must configure its own Drive root (Settings → Google) before uploads
 * work at all.
 */
export async function createMeetingDraftFolder(
  cred: DriveCredential,
  meetingId: string,
  meetingDate: string,
  meetingTitle: string,
  /**
   * For callers with no request — the inbound-email webhook is one. Without it
   * `getTenantId()` reads nothing, and in a multi-tenant deployment the null
   * that follows would send this function to the PLATFORM's Drive root and
   * `getTenantDb()` below would throw. Request routes omit it.
   */
  explicitTenantId?: string
): Promise<string> {
  const tenantId = explicitTenantId ?? (await getTenantId());
  const rootFolderId = tenantId
    ? await getTenantSetting("driveRootFolderId", tenantId)
    : await getPlatformSetting("driveRootFolderId");
  if (!rootFolderId) {
    throw new Error(
      "Drive root folder is not configured for this district — set it up in Settings > File Storage."
    );
  }
  const year = meetingDate.slice(0, 4);
  const parentFolderId = await getOrCreateSubfolder(cred, year, rootFolderId);
  const folderName = meetingFolderName("DRAFT", meetingDate, meetingTitle);
  const folderId = await createFolder(cred, folderName, parentFolderId);

  const db = await getTenantDb(explicitTenantId);
  await db
    .update(meetings)
    .set({ driveFolderId: folderId })
    .where(eq(meetings.id, meetingId));

  return folderId;
}

/**
 * Resolve the meeting's draft folder, recreating it if the cached id is stale
 * (e.g. it was created in My Drive before the tenant switched to a Shared
 * Drive — uploads to a stale folder fail with a 403 quota error). Verifies
 * reachability first; on failure clears the cached id and creates a fresh
 * folder under the current Drive root.
 */
export async function resolveMeetingDraftFolder(
  cred: DriveCredential,
  meeting: {
  id: string;
  driveFolderId: string | null;
  date: string;
  title: string;
},
  /** See createMeetingDraftFolder: for callers with no request context. */
  explicitTenantId?: string
): Promise<string> {
  if (meeting.driveFolderId) {
    try {
      await getFileMetadata(cred, meeting.driveFolderId);
      return meeting.driveFolderId;
    } catch {
      const db = await getTenantDb(explicitTenantId);
      await db
        .update(meetings)
        .set({ driveFolderId: null })
        .where(eq(meetings.id, meeting.id));
    }
  }
  // No folder yet (creation at meeting-create time may have failed — it's
  // non-fatal there) or the cached one is unreachable: create one now.
  return createMeetingDraftFolder(cred, meeting.id, meeting.date, meeting.title, explicitTenantId);
}

/** Subfolder that holds a meeting's generated outputs (minutes, summary, podcast). */
const RECORDS_SUBFOLDER_NAME = "Records";

/**
 * Get (or lazily create) the "Records" subfolder inside a meeting's Drive
 * folder. Generated outputs — approved minutes, the board summary PDF, and
 * (future) podcast audio — live here, kept separate from the agenda
 * attachments that sit at the top level of the meeting folder.
 *
 * Pass the meeting's existing `driveFolderId` as the parent. Created on first
 * use, so meetings that never produce outputs don't get an empty folder.
 */
export async function getOrCreateRecordsFolder(cred: DriveCredential, meetingFolderId: string): Promise<string> {
  return getOrCreateSubfolder(cred, RECORDS_SUBFOLDER_NAME, meetingFolderId);
}

/** Tenant-wide folder, under the Drive root, holding the district's retention record. */
export const PUBLIC_RECORD_FOLDER_NAME = "Public Record";

/**
 * Find or create the year subfolder (e.g. `Public Record/2026`) under the
 * tenant's "Public Record" folder, itself directly under the Drive root —
 * the same root/year nesting `createMeetingDraftFolder` uses for meeting
 * folders.
 *
 * Within a year, this is flat across every meeting: a standing copy of each
 * published agenda and each approved (non-private) minutes file, so a
 * secretary can pull a given year's whole agenda-and-minutes retention
 * record from one folder instead of opening every meeting folder in turn.
 * File names lead with the meeting date, so they sort chronologically within
 * the year and don't collide once flattened together.
 *
 * Takes `tenantId` explicitly rather than reading it from request context —
 * callers include both request handlers and the publish step, which already
 * threads its tenantId explicitly for the same reason (see
 * publish-agenda-artifact.ts).
 *
 * Throws when no Drive root is configured.
 */
export async function getOrCreatePublicRecordFolder(
  cred: DriveCredential,
  tenantId: string | null,
  year: string
): Promise<string> {
  const rootFolderId = tenantId
    ? await getTenantSetting("driveRootFolderId", tenantId)
    : await getPlatformSetting("driveRootFolderId");
  if (!rootFolderId) {
    throw new Error(
      "No Google Drive folder is configured for this district. Set one up in Settings → Google before publishing."
    );
  }
  const publicRecordFolderId = await getOrCreateSubfolder(cred, PUBLIC_RECORD_FOLDER_NAME, rootFolderId);
  return getOrCreateSubfolder(cred, year, publicRecordFolderId);
}


/**
 * Get the direct view URL for a Drive file.
 */
export function getViewUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${fileId}/view`;
}
