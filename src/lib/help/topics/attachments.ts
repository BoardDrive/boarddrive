import type { HelpTopic } from "@/lib/help/types";

const EDITORS = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "STAFF"] as const;
const ADMINS = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN"] as const;

/**
 * The item editor and attachments — audit area C.
 *
 * Attachments carry the app's most confusing privacy rules and four distinct
 * upload paths, which is why this is its own file rather than part of
 * meetings.ts.
 */
export const ATTACHMENT_TOPICS: HelpTopic[] = [
  {
    id: "add-attachment",
    title: "Four ways to attach a file",
    guide: "attach-file",
    keywords: ["attach", "upload", "add file", "document", "pdf", "drive"],
    phrasings: [
      "put the contract in front of the board",
      "add supporting paperwork to an item",
      "attach a spreadsheet to the budget item",
      "link out to a state report instead of uploading it",
      "paste an email into the agenda",
    ],
    roles: [...EDITORS],
    href: "/meetings/:meetingId/items/:itemId",
    tour: { tourId: "edit-item", target: "item-upload" },
    body: `Open the agenda item and use the :icon:upload: upload area. Four routes, all ending in the same attachments list:

**From your computer** — drag files in or browse. Accepts PDF, Word, Excel, PowerPoint, and images, up to 100 MB each. Files are stored in private hosted storage unless this district has moved uploads to Google Drive.

**From Google Drive** — the picker opens your district's Drive so you can attach a file that already lives there, without downloading it first. This option is only shown when the district stores files in Drive.

**Paste HTML** — paste formatted content straight from a web page or email and it becomes an attachment.

**Add a link** — for material that should stay where it is, like a state website or a long report hosted elsewhere.

Upload several files at once; each is processed independently, so one failure doesn't lose the rest.`,
  },
  {
    id: "attachment-private",
    title: "Making a single attachment private",
    guide: "attachment-private",
    keywords: ["private file", "confidential attachment", "hide attachment", "redact"],
    phrasings: [
      "one file should stay off the public agenda",
      "public memo with a confidential exhibit behind it",
      "keep an evaluation out of the public packet",
      "why is my public file still hidden",
    ],
    roles: [...ADMINS],
    href: "/meetings/:meetingId/items/:itemId",
    tour: { tourId: "edit-item", target: "item-attachments" },
    body: `Every attachment has its own :icon:lock: private toggle in the attachments list, independent of the item and section it sits in.

That means one item can carry a public cover memo and a private exhibit at the same time — which is usually what you want for a personnel or negotiation item.

Private attachments are excluded from the Public Agenda and the Public Packet, and appear in the Board Agenda and Board Packet. They're marked with a red **PRIVATE** tag in the app.

Privacy stacks: an attachment counts as private if the attachment, its item, **or** its section is private. So a public file inside a private section stays out of public documents regardless of its own toggle.

Set this before publishing where you can.`,
  },
  {
    id: "ai-file-descriptions",
    title: "AI file names and descriptions",
    keywords: ["ai description", "auto name", "filename", "regenerate", "summary of file"],
    phrasings: [
      "the file name is a scanner code nobody can read",
      "give the attachment a readable label",
      "the generated description is wrong",
      "rerun the description after replacing a file",
    ],
    roles: [...EDITORS],
    href: "/meetings/:meetingId/items/:itemId",
    tour: { tourId: "edit-item", target: "item-attachments" },
    body: `When your district has AI file descriptions turned on (they are on by default, on every plan), uploaded files get a readable label and a short description generated automatically — so "Scan_20260714_0003.pdf" becomes something a board member can recognise on the agenda.

Both are editable. Click into the name or description and type over it; your text is kept and won't be regenerated behind you.

Whether a file is actually read is your district's choice under **Settings → AI Tools → Sending attachments to AI**: always send (the default), ask on every upload, or never send. Personal information is removed before anything is sent. Closed-session files are never sent automatically: the uploader is asked, and only an administrator can approve sending one.

**Regenerate** re-runs the AI on a single attachment. Use it when you've replaced the underlying file, or when the first pass misread a scan.

Descriptions are a convenience for scanning the agenda, not a substitute for the document. They can miss things, especially on poor scans and dense tables. Read the file before relying on the description in a board discussion.`,
  },
  {
    id: "reorder-attachments",
    title: "Reordering attachments",
    keywords: ["reorder", "order", "sort files", "drag attachment", "first"],
    phrasings: [
      "the cover memo should come before the exhibits",
      "put the summary at the top of the file list",
      "change which document shows first",
    ],
    roles: [...EDITORS],
    href: "/meetings/:meetingId/items/:itemId",
    tour: { tourId: "edit-item", target: "item-attachments" },
    body: `Drag attachments in the item's list to change their order.

The order matters more than it looks. It's the order they appear on the agenda, and the order they're merged into the board packet — so the cover memo should sit above the exhibits, not below them.

Board members read the packet front to back. Putting a 90-page appendix ahead of the one-page summary is the difference between a prepared board and an unprepared one.`,
  },
  {
    id: "view-document",
    title: "Reading a document without downloading it",
    keywords: ["preview", "view file", "open pdf", "inline", "read attachment"],
    phrasings: [
      "read an attachment without saving it",
      "the word document will not open in the page",
      "check how an attachment looks to a board member",
    ],
    roles: [...EDITORS],
    href: "/meetings/:meetingId",
    tour: { tourId: "meeting-view", target: "meeting-content" },
    body: `Click any attachment in the agenda viewer to open it in place. PDFs and images render inside the page. Word, Excel, and PowerPoint files on hosted storage are download-only until the district moves files to Google Drive, which can preview them inline.

This is how most board members read the material, so it's worth checking your own attachments this way before publishing. A scanned page that's upside-down or a spreadsheet that's unreadable at page width is much more obvious here than in the editor.

If a file won't render, it can still be downloaded and opened locally. Very large files and unusual formats are the common causes.`,
  },
  {
    id: "recommended-action",
    title: "Recommended actions: motion, statement, attendance",
    keywords: ["motion", "recommended action", "vote", "roll call", "attendance", "quorum", "statement", "resolution"],
    phrasings: [
      "write the wording the board will read aloud",
      "this item is informational with no vote",
      "we need each member's vote recorded on this one",
      "where do I type the motion",
    ],
    roles: [...EDITORS],
    href: "/meetings/:meetingId/items/:itemId",
    tour: { tourId: "edit-item", target: "item-details-form" },
    body: `Each item can carry a recommended action, so the board knows what it's being asked to do. It's board-only: it appears on the board's agenda and in the board view of the agenda, never on the public agenda.

**Motion** — the wording to be moved and seconded. Write it as it should be read aloud.

**Statement** — for informational items with no vote. Says what the item is for.

**Attendance** — a roll call of who is present, such as the one that establishes quorum.

A section can also carry its own recommended action, which is how a consent agenda gets one motion covering many items.

Getting the wording right here saves time in the room. A board that has to redraft a motion live is a board reading an unclear agenda.`,
  },
  {
    id: "review-writing",
    title: "AI Review Writing",
    keywords: ["review writing", "grammar", "spelling", "proofread", "clarity", "rewrite"],
    phrasings: [
      "check my agenda item for typos",
      "the motion wording reads badly",
      "proofread what I wrote",
      "tidy up a description before publishing",
    ],
    roles: [...ADMINS],
    requiresPro: true,
    requiresTool: "aiReviewWritingEnabled",
    href: "/meetings/:meetingId/items/:itemId",
    tour: { tourId: "edit-item", target: "item-review-writing" },
    body: `The :icon:pencil: **Review Writing** control checks an item's title, description, and recommended action for spelling, grammar, and clarity, then offers suggestions.

You get one suggested version per field. Tick the ones you want, edit any of them if you like, then press **Apply selected**. Nothing changes until you apply — the suggestions sit alongside your text rather than replacing it.

It's genuinely good at catching the typo you've read past four times, and at flagging a motion whose wording is ambiguous. It's less good at district-specific language: it may "correct" a program name or a statutory phrase that was right to begin with. Read each suggestion before you tick it.

It has no switch of its own: it's available to Admins and Superusers on the paid plan whenever the district's AI features are on (Settings → AI Tools → Artificial Intelligence).`,
  },
  {
    id: "attachment-size-limits",
    title: "File size and format limits",
    keywords: ["too large", "file size", "limit", "won't upload", "format", "100 mb", "error"],
    phrasings: [
      "my upload keeps failing",
      "the scan is too big to attach",
      "what file types can I put on the agenda",
      "a file did not make it into the packet",
    ],
    roles: [...EDITORS],
    href: "/meetings/:meetingId/items/:itemId",
    tour: { tourId: "edit-item", target: "item-upload" },
    body: `Individual uploads are capped at **100 MB**. Accepted formats are PDF, Word, Excel, PowerPoint, and common images.

A separate, lower threshold matters for packets: attachments over **10 MB** are left unchecked by default when building a board packet, because merging them makes a file too big to email comfortably. You can tick them back on.

Some files can't be merged into a packet PDF at all — link attachments, and formats that don't convert. Those still appear on the agenda; they just won't be inside the packet.

If a large scan won't upload, re-exporting the PDF at a lower resolution usually solves it and makes the packet far more usable for the board.`,
  },
];
