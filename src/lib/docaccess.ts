/**
 * DocAccess (docaccess.com) — a third-party accessible viewer for PDFs.
 *
 * A district with its own DocAccess account turns this on in Settings → Public
 * Agenda Visibility. The public agenda viewer then loads DocAccess's helper
 * script and marks each public PDF attachment with `data-docaccess-url`, the
 * attribute DocAccess documents for documents opened from non-link elements.
 * Our attachment rows are buttons that open an in-app viewer, not `<a href>`s
 * to `.pdf` files, so without the attribute the script finds nothing.
 *
 * The script does nothing on its own beyond inventorying: a document only gets
 * the accessible viewer once the district's DocAccess administrator enables it
 * in their DocAccess control panel.
 *
 * Scope, deliberately narrow:
 *   - Only the public agenda viewer, and only for a reader who cannot see
 *     private content. The script reports the document links it finds to
 *     DocAccess, so it must never run on a page listing closed-session files.
 *   - Only when agendas are public. DocAccess fetches each document anonymously
 *     from its own servers; behind sign-in it would get a 404.
 *   - Only stored PDFs. The generated agenda PDF is already tagged (PDF/UA, see
 *     src/lib/pdf/agenda-pdf-tagged.ts), and a Google-native file exported to
 *     PDF on each request produces new bytes every time, which DocAccess reads
 *     as a new version and reprocesses.
 *
 * This module is client-safe.
 */
import type { Attachment } from "@/lib/types";
import { hasStoredBytes } from "@/lib/storage/file-ref";

/** Tenant setting key. Unset or anything but "true" means off. */
export const DOCACCESS_SETTING_KEY = "docAccessEnabled";

export const DOCACCESS_SCRIPT_SRC = "https://docaccess.com/docbox.js";

export function docAccessSettingEnabled(value: string | null | undefined): boolean {
  return value === "true";
}

/**
 * The URL DocAccess should know this attachment by, or null when the
 * attachment is not one DocAccess should see.
 *
 * DocAccess identifies a document by a hash of its URL, so this must be the
 * stable file route — never a signed or expiring URL. It is relative; DocAccess
 * resolves it against the page, which carries the district's `/{slug}` prefix.
 */
export function docAccessUrlFor(
  attachment: Pick<
    Attachment,
    "id" | "isPrivate" | "mimeType" | "driveFileId" | "storageKey" | "storageProvider" | "url" | "htmlContent"
  >,
  prefix: string,
): string | null {
  if (!attachment.id || attachment.isPrivate) return null;
  const mime = attachment.mimeType.split(";")[0].trim().toLowerCase();
  if (mime !== "application/pdf") return null;
  if (!hasStoredBytes(attachment)) return null;
  return `${prefix}/api/attachments/${attachment.id}/file`;
}
