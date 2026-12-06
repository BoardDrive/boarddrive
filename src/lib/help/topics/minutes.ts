import type { HelpTopic } from "@/lib/help/types";

const EDITORS = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "STAFF"] as const;
const SUPERUSERS = ["PLATFORM_ADMIN", "SUPERUSER"] as const;

/**
 * Minutes — audit area F.
 *
 * Minutes are a legal record in most states, so these topics are consistently
 * clear about which artefact is a draft and which is the record.
 */
export const MINUTES_TOPICS: HelpTopic[] = [
  {
    id: "minutes-overview",
    title: "How minutes work end to end",
    keywords: ["minutes", "workflow", "record", "approve", "process", "how do minutes work"],
    phrasings: [
      "walk me through the minutes process",
      "which version of the minutes is the official one",
      "what do I do with minutes after the board approves them",
      "we are new to keeping minutes here",
    ],
    roles: [...SUPERUSERS],
    requiresPro: true,
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-tools-create-minutes", openTrigger: "edit-tools" },
    body: `Four stages, and it's worth knowing which artefact is which.

**Capture** — during the meeting, either in Minutes Mode on screen or on paper.

**Draft** — the captured notes, or a draft generated from a recording by AI Minute Maker.

**Draft** — Tools → Minutes → *Draft minutes after meeting*, where you correct names, votes, and wording. When you are ready to finish the draft in Google Docs, *Export to Google* hands it over — editing moves there and the draft here becomes read-only.

**Approve and upload** — the board approves minutes at a later meeting; you then upload the approved file, which becomes the record shown on the meeting and available to download.

Only the uploaded approved file is the record. Everything before it is working material, however polished it looks. If your board has approved minutes, upload them — don't leave the draft standing in for them.`,
  },
  {
    id: "minutes-mode",
    title: "Taking minutes during the meeting",
    guide: "minutes-mode",
    keywords: ["minutes mode", "live", "during meeting", "take notes", "capture", "in the room"],
    phrasings: [
      "type notes while the meeting is happening",
      "record what is said as we go",
      "take the minutes live in the room",
      "the secretary needs to work on screen during the meeting",
    ],
    roles: [...SUPERUSERS],
    requiresPro: true,
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-tools-create-minutes", openTrigger: "edit-tools" },
    body: `Minutes Mode opens a panel alongside the agenda so you can record what happens as it happens, item by item, without leaving the meeting view.

Open it from the :icon:tools: **Tools → Minutes → Capture minutes during meeting** menu, or by opening the meeting with minutes mode on.

You can record notes per item and per section, capture attendance with the roll call grid, and record motions with mover, seconder, and each member's vote.

Working directly against the agenda is the point — notes attach to the item they belong to, so nothing has to be reconciled afterwards.

Your work saves as you go. If the room's connection drops, finish on paper rather than risking the gap.`,
  },
  {
    id: "roll-call-and-votes",
    title: "Recording attendance and votes",
    guide: "roll-call-and-votes",
    keywords: ["roll call", "attendance", "vote", "aye", "nay", "abstain", "absent", "who voted"],
    phrasings: [
      "record who was present and who was absent",
      "log a member arriving late",
      "capture how each member voted",
      "who moved and who seconded",
    ],
    roles: [...SUPERUSERS],
    requiresPro: true,
    href: "/meetings/:meetingId",
    tour: { tourId: "minutes-review", target: "minutes-roll-call" },
    body: `Two grids inside Minutes Mode.

**Roll call** records who was present, absent, or arrived late. Set it at the start; it carries through the meeting.

**Motion votes** record each motion with its mover, seconder, and every member's vote individually — which is what a roll-call vote requires, as opposed to a voice vote where only the outcome is minuted.

Members marked **Absent** at roll call start out marked Absent on every motion after it. When someone arrives, untick Absent on the motion where they walk in (or just mark their vote) — the motions after that one no longer show them absent. Absent members are named in the minutes after the vote. This works after the meeting too: mark someone absent at roll call the next day and every motion where they have no vote recorded is marked Absent, stopping at the first motion they did vote on.

Recording votes per member as they're cast is far more reliable than reconstructing them afterwards from memory or audio. Transcription in particular is poor at attributing votes to the right person.

If your board records votes on paper instead, the Motion Tracking sheet gives you a printable version of the same grid to enter later.`,
  },
  {
    id: "edit-minutes",
    title: "Editing minutes after the meeting",
    guide: "draft-minutes",
    keywords: ["edit minutes", "fix minutes", "after meeting", "minutes review", "correct"],
    phrasings: [
      "clean up the notes from last night",
      "correct a name in the minutes",
      "the vote count in the draft is wrong",
      "polish the minutes before the board sees them",
    ],
    roles: [...SUPERUSERS],
    requiresPro: true,
    href: "/meetings/:meetingId/minutes-review",
    tour: { tourId: "minutes-review", target: "minutes-review-list" },
    body: `The :icon:tools: **Tools → Minutes → Draft minutes after meeting** option opens the minutes for review against the agenda, so you can check each item's notes alongside the item itself.

This is where a draft becomes something you'd put in front of the board. Correct names, confirm movers and seconders, check vote counts, tidy the wording.

It's Superuser-only, and it doesn't depend on AI Minute Maker — you can write and correct minutes by hand on any plan.

**Export to Google** copies the draft into a Google Doc and moves editing there: the sheet here goes read-only and shows the Doc instead, and BoardDrive never writes to that Doc again. To bring editing back here, choose **Disconnect from Google Docs** from the arrow beside *Open in Google Docs*. Use it when you'd rather finish in Google Docs — not before you've checked the names and votes here.

**Choosing where the Doc goes.** The export dialog asks where to save it: this meeting's folder in the district's Google Drive, or a folder you pick in your own Google Drive. In your own Drive the Doc is yours — you can move, rename and file it with your other drafts — and it is shared with the district's other superusers so they can edit it too. A Doc in the district's Shared Drive belongs to the drive, so whether you can move it depends on your role there. Settings → Minutes Tools picks which option the dialog starts on.

Names and votes deserve the most attention, especially on AI-drafted minutes. Everything else in a set of minutes can be corrected at approval; a misattributed vote is the one that causes a real problem.`,
  },
  {
    id: "upload-approved-minutes",
    title: "Uploading approved minutes",
    guide: "upload-approved-minutes",
    keywords: ["approved minutes", "upload minutes", "final", "signed", "official record"],
    phrasings: [
      "the board approved the minutes last night",
      "post the signed minutes",
      "put the final minutes on the meeting",
      "there is no minutes download on an old meeting",
    ],
    roles: [...SUPERUSERS],
    requiresPro: true,
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-tools-upload-minutes", openTrigger: "edit-tools" },
    body: `Once the board has approved the minutes for a meeting, upload the approved file from the :icon:tools: **Tools → Minutes Tools** menu: :icon:upload: **Upload final minutes**.

The uploaded file becomes the record for that meeting. An **Approved Minutes** download appears in the Print menu, and the minutes become available from the meeting itself — which is where the public and the board look for them.

The download only appears once a file has been uploaded, so an absent option means the upload hasn't happened yet.

Whether the minutes were drafted here or moved to Google Docs, the upload is the same dialog. From Google Docs, download the approved version as a PDF (File → Download → PDF) and upload that, or upload a signed scan.

A meeting keeps one approved copy. Uploading again replaces the one on file (the dialog says so first), so a corrected or signed version never sits beside an older one.

Remember that minutes are approved at a *later* meeting than the one they cover. The upload usually happens weeks after the meeting, which is exactly why it gets forgotten. Make it part of your post-approval routine.`,
  },
  {
    id: "minutes-template-docx",
    title: "Draft Minutes (Word)",
    keywords: ["template", "word", "docx", "download template", "offline minutes", "draft minutes"],
    phrasings: [
      "I would rather write minutes in word",
      "get a starting document with the agenda already in it",
      "take minutes offline where there is no internet",
    ],
    roles: [...SUPERUSERS],
    requiresPro: true,
    href: "/meetings/:meetingId/edit",
    // No tour: this used to point at a Tools menu row that no longer exists.
    // The download moved to the Print button inside Draft Minutes, which has no
    // tour target of its own — and unlike the menu row, it correctly disappears
    // once the minutes have been handed to Google Docs.
    body: `Downloads a Word document pre-filled with the meeting's agenda structure — sections, items, and motions — with space to write minutes under each.

For secretaries who'd rather work in Word than on screen, and for keeping a working copy when the meeting is somewhere with poor connectivity.

It's a starting document, not a round trip: filling it in doesn't send anything back to the app. When the minutes are approved, upload the final file as the approved minutes.

Open :icon:tools: **Tools → Draft minutes after meeting** and use the :icon:printer: Print button there. It is offered before the minutes are exported to Google Docs; after that the Doc is the draft and there is nothing left here to print.`,
  },
  {
    id: "where-are-minutes",
    title: "Where board members find minutes",
    keywords: ["find minutes", "past minutes", "where are minutes", "download minutes", "public"],
    phrasings: [
      "a resident is asking for the minutes",
      "where do I read the minutes from a past meeting",
      "the minutes we approved are not showing anywhere",
      "download minutes from an old meeting",
    ],
    roles: [...EDITORS],
    href: "/archive",
    tour: { tourId: "archive", target: "archive-search" },
    body: `Approved minutes appear on the meeting they belong to, and download from that meeting's Print menu as **Approved Minutes**.

To find minutes for a past meeting, go to the **Archive**, find the meeting, and open it. The Archive covers every published meeting and is searchable by keyword and school year.

If a meeting shows no minutes, the approved file hasn't been uploaded — the most common reason by far, since approval happens weeks later. Drafts and in-progress minutes are not visible to board members or the public; only the uploaded approved file is.

If someone can't find minutes they're sure were approved, check the upload before assuming a permissions problem.`,
  },
];
