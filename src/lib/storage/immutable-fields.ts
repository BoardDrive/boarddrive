/**
 * Attachment columns that identify stored bytes or describe those bytes.
 * PUT must reject writes to every name here — adding a storage column without
 * adding it to this list is how a caller could re-point a row at another
 * tenant's object and stream it through the file route.
 */
export const IMMUTABLE_ATTACHMENT_FIELDS = [
  "driveFileId",
  "storageKey",
  "storageProvider",
  "mimeType",
  "fileSize",
] as const;

export type ImmutableAttachmentField = (typeof IMMUTABLE_ATTACHMENT_FIELDS)[number];

export function immutableAttachmentWriteError(body: Record<string, unknown>): string | null {
  const present = IMMUTABLE_ATTACHMENT_FIELDS.filter((field) => body[field] !== undefined);
  if (present.length === 0) return null;
  return `${IMMUTABLE_ATTACHMENT_FIELDS.join(", ")} cannot be changed after upload`;
}
