/**
 * Office files (Word, Excel, PowerPoint) kept in Google Drive are previewed as
 * a PDF that the server converts with the district's own Drive credential
 * (`GET /api/attachments/[id]/file?as=pdf`).
 *
 * They used to be framed from `drive.google.com/file/d/{id}/preview`. That
 * embed loads as the VIEWER's Google account, and the only member of a
 * district's Shared Drive is its service account (or share group), so every
 * board member, staff member and public visitor got Drive's "Request access"
 * page instead of the document. Client-safe: no server imports.
 */

/** Source Office type → the Google type Drive converts it into on copy. */
export const OFFICE_GOOGLE_IMPORT_TYPES: Readonly<Record<string, string>> = {
  "application/msword": "application/vnd.google-apps.document",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "application/vnd.google-apps.document",
  "application/vnd.ms-excel": "application/vnd.google-apps.spreadsheet",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    "application/vnd.google-apps.spreadsheet",
  "application/vnd.ms-powerpoint": "application/vnd.google-apps.presentation",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "application/vnd.google-apps.presentation",
};

export function isConvertibleOfficeType(mimeType: string): boolean {
  return Object.hasOwn(OFFICE_GOOGLE_IMPORT_TYPES, mimeType.split(";")[0].trim().toLowerCase());
}

/** Query string the file route reads to serve the converted PDF. */
export const OFFICE_PDF_PARAM = "as=pdf";
