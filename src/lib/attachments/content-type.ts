/**
 * Which content types an attachment may be STORED as, and which may be SERVED
 * inline from the app's origin.
 *
 * Both exist because the stored type used to be whatever the uploader said. The
 * file route then served it back as `Content-Type`, inline, and only forced a
 * download for five exact types — so `application/x-anything+xml` rendered as an
 * XML document on the app origin, where an XHTML-namespaced <script> runs with
 * the viewer's session (`nosniff` does not stop a browser rendering XML). Two
 * independent controls, because either alone is one bug away from the same hole:
 *
 *  1. STORE the type the file's extension earns. `storedMimeType()`. The
 *     extension table is closed. Only when the name says nothing is the client's
 *     declaration consulted, and then only if it is one of the passive types
 *     below; anything else becomes `application/octet-stream`, which no browser
 *     renders.
 *  2. SERVE inline only an allow-list of types a browser shows passively. Every
 *     other type — including any `+xml` subtype and anything stored before (1)
 *     existed — is a download under `Content-Security-Policy: sandbox`.
 *     `isInlineSafeType()`.
 */

const OFFICE_TYPES = {
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
} as const;

/** The types a file extension may be stored as. Mirrors the upload dialog's `accept`, plus plain text. */
const TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  txt: "text/plain",
  csv: "text/csv",
  ...OFFICE_TYPES,
};

export const FALLBACK_MIME_TYPE = "application/octet-stream";

function extensionOf(fileName: string): string {
  const base = fileName.split(/[/\\]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

/** Types a browser displays without running anything in the page. */
const INLINE_SAFE = new Set<string>([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "text/plain",
  "text/csv",
  FALLBACK_MIME_TYPE,
  ...Object.values(OFFICE_TYPES),
]);

/**
 * May this stored type be served inline from the app origin? An allow-list: an
 * unknown type, a missing one, or any `+xml` / `html` / `svg` variant is not.
 */
export function isInlineSafeType(mimeType: string | null | undefined): boolean {
  const base = (mimeType ?? "").split(";")[0].trim().toLowerCase();
  return INLINE_SAFE.has(base);
}

/**
 * The content type to record for an uploaded file. The extension decides; the
 * client's `declared` type is a fallback for a name with no known extension, and
 * is honoured only when it is itself inline-safe.
 */
export function storedMimeType(fileName: string, declared?: string | null): string {
  const fromName = TYPE_BY_EXTENSION[extensionOf(fileName)];
  if (fromName) return fromName;
  if (isInlineSafeType(declared)) return (declared as string).split(";")[0].trim().toLowerCase();
  return FALLBACK_MIME_TYPE;
}
