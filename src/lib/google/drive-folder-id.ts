/**
 * Pull a folder id out of whatever an admin pastes.
 *
 * Admins copy the URL from Drive's address bar far more often than they dig
 * out the bare id, and the two are indistinguishable to a `value.trim()`. Kept
 * out of the components that use it because both the folder field and the
 * Connect Google Drive modal accept the same paste, and a component importing
 * another component for a regex is the kind of edge that turns into a cycle.
 */
const DRIVE_URL_PATTERN =
  /drive\.google\.com\/(?:drive\/(?:u\/\d+\/)?folders\/|open\?id=|file\/d\/)([a-zA-Z0-9_-]{10,})/;

/** Pull the folder id out of a pasted Drive URL; pass a bare id through. */
export function extractDriveFolderId(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(DRIVE_URL_PATTERN);
  return match ? match[1] : trimmed;
}
