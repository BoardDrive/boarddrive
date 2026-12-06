/**
 * The shape of a minutes export to Google, and the URLs it is read through.
 * No server imports — both editors and the route share this file.
 *
 * Exporting is a ONE-WAY DOOR. Once a meeting's minutes exist as a Google Doc,
 * that Doc is the draft: the sheet here goes read-only and this app never
 * writes to the Doc again. The alternative was two editors over one document
 * and no merge, which is not a thing anyone can be asked to reason about
 * mid-approval.
 *
 * **The door closes for the meeting, not for the person who walked through
 * it.** A personal-Drive export that locked only the exporter would leave the
 * district's other SUPERUSERs typing into a draft that had stopped being the
 * record — two documents diverging, which is the exact failure the one-way
 * door exists to prevent. So ANY row against the meeting means read-only for
 * everyone.
 *
 * Who can *open* the result is a separate question, and `viewable` carries it:
 * a district Doc sits in the Shared Drive the whole board can reach, while a
 * personal one was created under `drive.file` — a scope that grants this app
 * sight of the files it made for THAT user, and nothing of anyone else's.
 */

/** Where the Doc was written. See `minutesGoogleDocs.location` in schema.ts. */
export type MinutesGoogleDocLocation = "district" | "personal";

export interface MinutesGoogleDocExport {
  driveFileId: string;
  webViewLink: string;
  location: MinutesGoogleDocLocation;
  /** ISO — when the hand-over happened. */
  createdAt: string;
  /** Who walked through the door. */
  exportedByUserId: string;
  /** Their name, for the message shown to everyone else. */
  exportedByName: string | null;
  /**
   * Can the CURRENT viewer open this document?
   *
   * False in exactly one case: a personal export being read by somebody other
   * than its author. The page is still read-only for them — the draft here is
   * not the record any more — but there is nothing to show them, because
   * framing `/preview` on a file they have no access to renders Google's
   * "you need access" screen inside our chrome. Worse than an honest
   * explanation of who to ask.
   */
  viewable: boolean;
  /**
   * Could the person who exported it edit the Doc, immediately afterwards?
   *
   * Only meaningful on a district export, and only ever reported when Drive
   * said so plainly — `null` means it could not be established, which is the
   * common case and must read as "no problem found" rather than a warning.
   *
   * It exists because a Shared Drive Doc inherits its access from drive
   * membership, and a member with the Viewer role gets a read-only copy of the
   * file the app just made for them. Combined with the one-way door that is a
   * dead end: the draft here has gone read-only, the Doc is the record, and the
   * person who pressed the button cannot type in either. Nothing is lost — the
   * Doc is sitting there and a Drive role change opens it — but they have to be
   * told, because from inside the app it just looks broken.
   */
  exporterCanEdit: boolean | null;
  /**
   * Has anyone edited the Doc since it was exported?
   *
   * Decides how hard disconnecting has to ask. Disconnect is a FORK, not an
   * undo — the Doc keeps everything typed into it and the draft here reverts
   * to the state it was exported in — so the cost depends entirely on this.
   * Untouched, nothing is lost and a plain confirm is right; edited, the
   * Google work is about to be stranded and the reader should have to say so
   * deliberately.
   *
   * `null` means Drive would not tell us, which the UI treats as "assume it
   * changed": an unnecessary warning costs a moment, a missing one costs the
   * edits.
   *
   * Absent means nobody has asked yet. The page-load read leaves it out —
   * it is a Drive round trip only the Disconnect dialog needs — and the
   * dialog fetches it (`GET …/minutes-google-doc?changed=1`) when it opens.
   */
  changedInGoogle?: boolean | null;
  /**
   * Only on the POST that just made a personal export: who it was shared with,
   * and who it could not be (`shareMinutesExport`). Not stored — sharing lives
   * in Google, and after this response `viewable` is the live answer.
   */
  sharing?: {
    sharedWith: string[];
    failed: string[];
    districtAccess: boolean | null;
  };
}

/**
 * The read-only rendering of a Doc, which is the only one that can be framed.
 *
 * `docs.google.com` answers the editor URL with `X-Frame-Options: SAMEORIGIN`,
 * so an iframe of `/edit` is a permanently blank box. `/preview` sets no such
 * header and renders the document read-only — which is exactly the mode this
 * page wants anyway, because editing belongs in the other tab from here on.
 */
/** Google's own export of the Doc, served to whoever is signed in to Google and can open it. */
export function googleDocExportUrl(driveFileId: string, format: "pdf" | "docx"): string {
  return `https://docs.google.com/document/d/${encodeURIComponent(driveFileId)}/export?format=${format}`;
}

export function googleDocPreviewUrl(driveFileId: string): string {
  return `https://docs.google.com/document/d/${encodeURIComponent(driveFileId)}/preview`;
}

/** "March 4, 2026" — the app's usual long date, off the row's ISO timestamp. */
export function formatExportedAt(createdAt: string): string {
  const d = new Date(createdAt);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}
