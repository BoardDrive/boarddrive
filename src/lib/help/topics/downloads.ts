import type { HelpTopic } from "@/lib/help/types";

const EDITORS = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "STAFF"] as const;
const ADMINS = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN"] as const;
const SUPERUSERS = ["PLATFORM_ADMIN", "SUPERUSER"] as const;

/**
 * Downloads and PDFs — audit area D.
 *
 * The governing rule, settled 2026-07-25: download options follow what a role
 * can *see*, not whether it can edit meetings. Staff get the Public Agenda;
 * ADMIN and above get everything, because canViewPrivateSection includes them.
 */
export const DOWNLOAD_TOPICS: HelpTopic[] = [
  {
    id: "which-download",
    title: "Which document should I download?",
    keywords: [
      "difference",
      "which pdf",
      "board agenda vs packet",
      "what should i print",
      "options",
      "public packet",
      "share packet",
      "foia",
      "records request",
      "safe to send",
    ],
    phrasings: [
      "which version do I send to the newspaper",
      "there are four print options and I do not know which",
      "what is safe to email outside the board",
      "which file goes on the website",
      "we got a records request for the packet",
      "which packet can I hand to a reporter",
    ],
    roles: [...EDITORS],
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-print" },
    body: `Four documents, easily confused — open the :icon:printer: **Print** menu on a meeting to see what's available for your role:

**Public Agenda** — titles and structure only, no private content. This is what goes on the district website and in the legal notice.

**Board Agenda** — the same agenda plus descriptions, recommended actions, and private sections. For the board, not the public.

**Public Packet** — the public agenda with its public attachments merged into one PDF. Safe to post, email to a reporter, or hand to a member of the public.

**Board Packet** — the full agenda with every attachment merged in, including private sections, private items, and private attachments. This is the traditional board binder as a single file, and it's what most board members actually read.

Rule of thumb: anything with "Board" in the name contains private content and must not be posted publicly or emailed outside the board.

For a records request, use the **Public Packet**. It is the single most useful safeguard in the app, because it removes the judgement call about which attachment was sensitive. If you're unsure which one you produced, the red PRIVATE markers are visible in the Board version and absent from the Public one — when in doubt, regenerate rather than guess.`,
  },
  {
    id: "download-agenda-pdf",
    title: "Downloading an agenda PDF",
    guide: "print-public-agenda",
    keywords: ["download", "print", "pdf", "agenda pdf", "export"],
    phrasings: [
      "get a copy of the agenda to print",
      "save the agenda as a file",
      "my colleague has a download option I do not have",
      "print the agenda for the board table",
    ],
    roles: [...EDITORS],
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-print" },
    body: `Use the :icon:printer: **Print** menu in the meeting editor, or the actions menu on any meeting card on the Dashboard.

What you're offered depends on what you're allowed to see. Staff get the Public Agenda. Admins and Superusers also get the Board Agenda and, on the paid plan, both packet versions.

That's the rule throughout: your download options are exactly what your role can already see on screen. If a colleague has an option you don't, it's their role, not a fault.

Downloads run in the background — start one and keep working; it appears when it's ready. Large board packets can take a minute or two to assemble.`,
  },
  {
    id: "board-packet",
    title: "Building a board packet",
    guide: "board-packet",
    keywords: ["packet", "board packet", "binder", "merge", "one pdf", "everything"],
    phrasings: [
      "make the binder for the board",
      "put the agenda and all the documents in one file",
      "assemble everything the board needs to read",
      "the packet came out too big to email",
    ],
    roles: [...ADMINS],
    requiresPro: true,
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-print-board-packet", openTrigger: "edit-print" },
    body: `The board packet merges the agenda and its attachments into a single PDF — the digital equivalent of the binder you used to hand out.

From the :icon:printer: **Print** menu, choose :icon:download: **Board Packet**. An options dialog opens before it builds:

**Layout.** *Attachments at end* groups everything after the agenda. *In between items* puts each item's attachments directly after that item — better for reading in the meeting, and what most boards prefer.

**Which attachments.** Every file is listed with a checkbox. Sensible defaults are pre-ticked; untick anything the board doesn't need.

Files over 10 MB start unticked, because including them produces a packet too large to email. Link attachments and non-convertible formats can't be merged at all and won't appear.`,
  },
  {
    id: "motion-tracking-sheet",
    title: "Motion tracking sheet",
    keywords: ["motion tracking", "vote sheet", "record votes", "tally", "by hand"],
    phrasings: [
      "print a sheet to write votes on during the meeting",
      "we tally votes on paper",
      "a tally sheet for the secretary",
    ],
    roles: [...SUPERUSERS],
    requiresPro: true,
    requiresTool: "showMotionTracking",
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-tools-motion-tracking", openTrigger: "edit-tools" },
    body: `A printable sheet listing every motion on the agenda with space to record who moved, who seconded, and how each member voted.

For boards that record votes on paper during the meeting and enter them afterwards. Download it from the :icon:tools: **Tools → Minutes Tools** menu (:icon:download: Motion tracking) before the meeting.

If your district captures votes live in the app instead, use Minutes Mode and skip this — the roll call and motion vote grids do the same job on screen.

Hidden by default for new districts. A Superuser can turn it on under Settings → Meeting Tools.`,
  },
  {
    id: "ai-summary-pdf",
    title: "AI Summary PDF",
    keywords: ["summary pdf", "board summary", "briefing", "prep document"],
    phrasings: [
      "one document that briefs the board on everything",
      "a short read for members who will not open the packet",
      "print all the item summaries together",
    ],
    roles: [...SUPERUSERS],
    requiresPro: true,
    requiresTool: "showSummary",
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-print-ai-summary-pdf", openTrigger: "edit-print" },
    body: `Collects the AI-generated summaries for every item into one document — a short briefing a board member can read in ten minutes to prepare.

Download it from the :icon:printer: **Print → Summaries** menu (:icon:download: AI Summary (pdf)). It requires AI item summaries to be enabled and summaries to have been generated for the meeting; without them the document is empty.

It is a preparation aid, not a record. It doesn't replace the agenda, the packet, or reading the underlying documents, and it shouldn't be posted publicly or filed as a board record.

Generate and review it yourself before circulating. Summaries are built from attachments, and an attachment that summarises badly is worth knowing about before the board reads it.`,
  },
];
