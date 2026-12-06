import type { HelpTopic } from "@/lib/help/types";

const EDITORS = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "STAFF"] as const;
const ADMINS = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN"] as const;
const SUPERUSERS = ["PLATFORM_ADMIN", "SUPERUSER"] as const;

/**
 * Meeting lifecycle and agenda structure — audit areas A and B.
 *
 * Facts here were read from source, not inferred from naming. Where a claim is
 * surprising (REVIEW is visible to board presidents only; clone drops
 * attachments; staff see only their own items) the source is cited in a
 * comment so the next person can re-verify rather than re-derive.
 */
export const MEETING_TOPICS: HelpTopic[] = [
  // ── Lifecycle ──────────────────────────────────────────────────────────
  {
    id: "meeting-lifecycle",
    title: "Draft, Review, and Published",
    keywords: ["status", "draft", "review", "published", "stages", "workflow", "pipeline"],
    phrasings: [
      "what do the coloured badges on a meeting card mean",
      "what is the difference between draft and review",
      "what stage is my agenda at right now",
      "do I have to go through review before publishing",
      "how do I move a meeting from one stage to the next",
    ],
    roles: [...EDITORS],
    href: "/dashboard",
    tour: { tourId: "edit-meeting", target: "edit-status-published", openTrigger: "edit-tools" },
    body: `Every meeting is in one of three states, shown as a coloured badge on its card.

**Draft** — the working state. Visible to staff and admins only. The board does not see drafts; their early look is the Review step below.

**Review** — an optional preview step before publishing. Who sees it is your district's choice: board presidents only (the default), or the whole board. Set it under Settings → Meeting Tools.

**Published** — live on the public agenda, subject to your district's visibility settings.

Only Superusers change a meeting's state, from the :icon:tools: **Tools → Status** menu in the meeting editor. The moves are reversible in both directions: you can publish and then unpublish, or pull a published meeting back to Review for late edits without dropping it all the way to Draft.`,
  },
  {
    id: "create-meeting",
    title: "Creating a meeting",
    guide: "new-meeting",
    keywords: ["new meeting", "create", "add meeting", "schedule"],
    phrasings: [
      "I need to set up next month's board meeting",
      "start a brand new agenda from scratch",
      "where is the button to make a meeting",
      "put a new meeting on the calendar",
      "begin building the September regular meeting",
    ],
    roles: [...SUPERUSERS],
    href: "/dashboard",
    tour: { tourId: "dashboard", target: "add-meeting-btn" },
    body: `Use the :icon:plus: **Add Meeting** button on the Dashboard. Only Superusers can create meetings — Admins and Staff won't see the button.

You'll enter a title, date, time, and location. Date, time, and location are pre-filled from your district defaults (Settings → Meeting), so most meetings need only a title and date.

New meetings always start as **Draft**, and as a **Regular Meeting** — change the type afterwards from **Edit Details** if you need to. Nothing is public until you explicitly publish.

Your district's ★ default template supplies the sections and items automatically. You can pick a different template instead, or copy the agenda of a past meeting.`,
  },
  {
    id: "meeting-types",
    title: "Meeting types",
    keywords: ["type", "regular", "special", "committee", "committee of the whole", "notice of quorum"],
    phrasings: [
      "should this be a special meeting or a committee meeting",
      "what do I pick in the type dropdown",
      "we are holding a committee of the whole",
      "does the type change who can see the agenda",
      "I chose the wrong meeting type",
    ],
    roles: [...EDITORS],
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-details" },
    body: `Five types are available: **Regular Meeting**, **Special Meeting**, **Committee Meeting**, **Committee of the Whole**, and **Notice of Quorum**.

The type appears on the agenda PDF and on meeting cards, and it's the hook templates bind to — if you've bound a template to "Committee Meeting", every new committee meeting starts from that template automatically.

Type doesn't change permissions, visibility, or the publishing flow. Two meetings of different types behave identically otherwise.

You can change a meeting's type after creation from **Edit Details**, but doing so does not retroactively re-apply that type's template. Apply the template separately if that's what you want.`,
  },
  {
    id: "publish-meeting",
    title: "Publishing a meeting",
    guide: "publish-meeting",
    keywords: ["publish", "make public", "go live", "post agenda", "release"],
    phrasings: [
      "put the agenda on the district website",
      "the board meeting is in three days and nothing is posted",
      "make this agenda available to the public",
      "what happens when I hit publish",
      "post the legal notice for this meeting",
    ],
    roles: [...SUPERUSERS],
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-status-published", openTrigger: "edit-tools" },
    body: `Publishing makes a meeting visible on the public agenda. Only Superusers can publish — Admins and Staff cannot, and won't see the control.

Publish from the :icon:tools: **Tools → Status** menu in the meeting editor. Only Draft and Review meetings can be published.

A checklist appears first, showing how many items are still marked Draft rather than Ready, and listing every public and private attachment so you can confirm nothing sensitive is in the wrong column. You can publish with items still in Draft — the checklist warns, it doesn't block.

Publishing is reversible. If your district has set a public-visibility delay, signed-out visitors still won't see the agenda until closer to the meeting date, even once it's published.`,
  },
  {
    id: "notify-board",
    title: "Notifying the board",
    guide: "notify-board",
    keywords: ["notify board", "email the board", "tell the board", "send the agenda", "agenda email", "sign-in link", "remind the board"],
    phrasings: [
      "let the board know the agenda is ready",
      "email everyone the agenda",
      "send the board a link to the agenda",
      "the board hasn't seen the agenda yet",
      "attach the agenda as a PDF",
    ],
    roles: [...ADMINS],
    body: `Tools → Board Tools → **Notify Board** emails each board member that an agenda is ready, with a sign-in link and the links or PDFs you choose. It appears once a meeting is in **Review** or **Published**. A meeting in Review gets a plain heads-up with the sign-in and agenda links; the AI summary, podcast and review call are added once it's published.

Choose which agenda to send: the **public agenda** (safe to forward), the **board agenda with public content only** (board detail, with anything private taken out), or the **full board agenda** — everything the board sees, closed session and Private notes included, so anyone it's forwarded to sees all of it. A document ticked under **Attach PDFs** goes as a PDF; unticked, it goes as a link. Add an optional note, untick anyone who shouldn't get this one, then choose **Send**.

Sending also shares the AI summary with the board in the app. If email isn't set up for the site, the dialog says so and Send stays off — ask your platform administrator.`,
  },
  {
    id: "unpublish-meeting",
    title: "Unpublishing or pulling back a meeting",
    guide: "unpublish-meeting",
    keywords: ["unpublish", "take down", "remove", "retract", "hide published"],
    phrasings: [
      "I published the wrong agenda by mistake",
      "take the agenda back down off the website",
      "pull a live agenda back so I can fix a typo",
      "we cancelled the meeting after posting it",
      "undo publishing an agenda",
    ],
    roles: [...SUPERUSERS],
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-status-draft", openTrigger: "edit-tools" },
    body: `Two ways to pull a published meeting back, both from the :icon:tools: **Tools → Status** menu and both Superuser-only.

**Unpublish** returns it to Draft. Use this when the meeting shouldn't have gone out at all.

**Move to Review** pulls it off the public schedule but keeps it visible to board presidents. Use this for late edits when the board still needs to see the agenda.

Neither is destructive — the agenda, attachments, and any minutes stay intact, and you can publish again afterwards.

Be aware that anyone who downloaded a PDF while the meeting was public still has it. Unpublishing changes what the site serves, not what has already left it.`,
  },
  {
    id: "move-to-review",
    title: "What Review status is for",
    keywords: ["review", "board president", "preview", "before publishing", "preview access"],
    phrasings: [
      "let the board president look at the agenda first",
      "I want someone to check the agenda before it goes public",
      "why can only one board member see this meeting",
      "let the whole board preview the agenda before it is published",
      "hold the agenda in a preview stage",
    ],
    roles: [...SUPERUSERS],
    requiresTool: "showMoveToReview",
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-status-review", openTrigger: "edit-tools" },
    body: `Review is an optional step between Draft and Published, giving the board an early look before the agenda goes public.

**You choose who gets that look.** Under Settings → Meeting Tools, "Who sees a meeting in Review" offers two answers:

- **Board President only** (the default) — regular board members cannot see a Review meeting at all. For them it is invisible until it's published.
- **All board members** — every board member sees it, so the whole board can read the agenda before it becomes public notice.

Either way, administrators and staff are unaffected: they can always see a meeting in Review, and the public never can.

You can reach Review from either direction: from Draft as a pre-publish step, or from Published to pull a live meeting back for late edits without resetting it to Draft.

If your district doesn't use this step, a Superuser can hide it entirely under Settings → Meeting Tools.`,
  },
  {
    id: "public-visibility-delay",
    title: "Controlling when the public sees an agenda",
    keywords: ["public", "visibility", "delay", "hidden", "72 hours", "when does it show"],
    phrasings: [
      "the agenda is published but nothing shows on the website",
      "a parent says they cannot see our agenda",
      "hold the agenda back until 72 hours before the meeting",
      "stop signed out visitors seeing agendas at all",
      "why is the public page empty",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/settings/meeting-tools",
    tour: { tourId: "meeting-tools", target: "settings-visibility" },
    body: `Two separate controls, both under Settings → Meeting Tools.

**Agenda visibility** decides whether signed-out visitors can see published agendas at all. Set it to Hidden and only signed-in users can reach them.

**Publication delay** holds published agendas back from the public until a set number of days before the meeting: immediately, 1, 2, 3, 7 or 14 days, or a custom number of days up to 30. Times are evaluated against the meeting's scheduled date and time in your district's time zone (Central unless you choose another under Settings → Meeting → Time Zone).

The delay applies only to signed-out visitors. Anyone signed in — board members, staff, admins — sees a published agenda the moment you publish it, regardless of the delay.

So a meeting can be genuinely published and still show nothing to the public. If someone reports a missing agenda, check this setting before assuming publishing failed.`,
  },
  {
    id: "clone-meeting",
    title: "Cloning a past meeting",
    guide: "clone-meeting",
    keywords: ["clone", "copy", "duplicate", "reuse", "last month"],
    phrasings: [
      "start this month from last month's agenda",
      "copy an old meeting instead of building it again",
      "reuse the agenda we ran in April",
      "why did the files not come across when I duplicated a meeting",
    ],
    roles: [...SUPERUSERS],
    href: "/dashboard",
    tour: { tourId: "dashboard", target: "add-meeting-btn" },
    body: `Cloning copies a previous meeting's agenda skeleton into a new Draft — sections, item titles, descriptions, and recommended actions. Start it from the Dashboard when creating a meeting, and pick the source meeting.

**Attachments are not copied.** Instead each cloned item gets a plain-text "Prior attachments" note listing the files that were on the original, so you know what to re-attach. Private attachments are deliberately left out of that list, since filenames alone can be sensitive.

The new meeting takes its own title, type, date, time, and location from what you enter — only the agenda structure comes from the source.

Cloning is usually faster than a template when this month's agenda closely resembles last month's. Use a template when you want the district's standard structure instead.`,
  },
  {
    id: "delete-meeting",
    title: "Deleting a meeting",
    keywords: ["delete", "remove meeting", "get rid of", "cancel"],
    phrasings: [
      "get rid of a meeting I created by accident",
      "the board cancelled the meeting, should I delete it",
      "wipe a test meeting out of the system",
      "remove a meeting permanently",
    ],
    roles: [...SUPERUSERS],
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-delete-meeting", openTrigger: "edit-tools" },
    body: `Deleting is Superuser-only, lives at the bottom of the :icon:tools: **Tools** menu in the meeting editor (the :icon:trash: delete action), and requires typing the meeting title to confirm.

It removes the meeting, its sections, and its items. This cannot be undone from the app.

In almost every case you want something else instead. To cancel a meeting the public has already seen, unpublish it or move it to Review — that removes it from the public agenda while keeping the record. To clear a mistaken draft nobody has seen, deleting is fine.

If the meeting has minutes or an uploaded approved-minutes file, treat deletion as a records question first. Your district's retention policy, not the app, decides whether that record can go.`,
  },
  {
    id: "edit-meeting-details",
    title: "Changing a meeting's date, time, or location",
    guide: "meeting-details",
    keywords: ["edit details", "change date", "reschedule", "move meeting", "location", "time"],
    phrasings: [
      "the meeting moved to a different night",
      "we are meeting in the high school library instead",
      "fix the start time on a published agenda",
      "rename a meeting after creating it",
      "the date on the agenda is wrong",
    ],
    roles: [...SUPERUSERS],
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-details" },
    body: `Use the :icon:pencil: **Edit Details** control in the meeting editor. Superuser-only.

You can change the title, type, date, time, and location at any point in the lifecycle, including after publishing. Changes take effect immediately — a published agenda updates in place rather than needing to be republished.

Two things to watch when rescheduling a published meeting. If your district uses a publication delay, it's measured against the *new* date and time, so moving a meeting later can pull the agenda back out of public view. And anyone who already downloaded the PDF has the old date on it.

Changing the type does not re-apply that type's template.`,
  },
  {
    id: "find-a-meeting",
    title: "Finding a meeting",
    keywords: ["find", "search", "where is", "past meeting", "archive", "old agenda"],
    phrasings: [
      "where did last year's agenda go",
      "look up when the board discussed the transportation contract",
      "I cannot find a meeting I know exists",
      "browse agendas from previous years",
      "narrow old meetings down to one school year",
    ],
    roles: [...EDITORS],
    href: "/archive",
    tour: { tourId: "archive", target: "archive-search" },
    body: `Two places, depending on how old the meeting is.

The **Dashboard** shows upcoming meetings in date order, with the next one featured at the top. Drafts and Review meetings appear here too, for the roles allowed to see them.

The **Archive** holds every published meeting. Use the :icon:search: search box to search by keyword, narrow to a date range, or pick a school year. Keyword search covers meeting titles and agenda content, so it's the fastest way to answer "when did we last discuss the transportation contract."

Unpublished meetings never appear in the Archive — a draft from six months ago is on the Dashboard, not in the Archive. If you can't find an old meeting in either place, check whether it was ever published.`,
  },

  // ── Agenda structure ───────────────────────────────────────────────────
  {
    id: "add-section",
    title: "Adding and organising sections",
    guide: "add-section",
    keywords: ["section", "add section", "numbering", "structure", "rename section"],
    phrasings: [
      "add a heading to the agenda",
      "I need a new part of the agenda for personnel",
      "rename call to order",
      "the numbering on my agenda is wrong",
      "collapse a long agenda down",
    ],
    roles: [...SUPERUSERS],
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-add-section" },
    body: `Sections are the top-level headings of the agenda — Call to Order, Consent Agenda, Action Items, and so on.

**:icon:plus: Create New Agenda Section** adds one to the end of the agenda; move it into place with **Reorder**, and numbering updates automatically. Only Superusers can add or delete sections. Admins and Staff work inside the sections that already exist.

Superusers rename a section by clicking its title inline, until the agenda is published.

Each section can carry its own recommended action or motion, which appears on the agenda above that section's items — useful for a consent agenda voted as a block.

Use **Collapse all** when a long agenda gets unwieldy; the app remembers which sections you had collapsed on your next visit.

To change section order, see "Moving sections".`,
  },
  {
    id: "reorder-sections",
    title: "Moving sections",
    guide: "reorder-sections",
    keywords: [
      "move section",
      "move",
      "reorder",
      "reorder sections",
      "reordering",
      "drag section",
      "change order",
      "section order",
      "rearrange",
      "agenda construction",
    ],
    phrasings: [
      "consent needs to come before action items",
      "drag a heading further up the agenda",
      "the grip handle is not showing",
      "put the parts of the agenda in the right order",
      "shuffle the agenda around",
    ],
    roles: [...SUPERUSERS],
    href: "/meetings/:meetingId/edit",
    // Ring + click the grip control so Show me enters reorder mode.
    tour: { tourId: "edit-meeting", target: "edit-reorder-btn", openTrigger: "edit-reorder-btn" },
    body: `Section order is the order the public agenda and board packet use — Call to Order before Consent, Consent before Action, and so on.

Only **Superusers** can reorder sections. On the meeting editor, click **Reorder** above the section list. That enters **Reorder mode**: drag each section by its handle into the new order, then click **Reorder** again (checkmark) when you are done.

Numbering updates automatically when you finish. Item order inside a section is changed the same way — drag items while still in Reorder mode.

Search must be cleared before Reorder mode is available; the **Reorder** button hides while a search filter is active.`,
  },
  {
    id: "private-sections-what",
    title: "What a private section is",
    keywords: ["private", "confidential", "closed session", "executive session", "hidden section"],
    phrasings: [
      "how does closed session appear to the public",
      "does marking something private hide the heading too",
      "what does the red private tag mean",
      "we go into executive session for personnel",
    ],
    roles: [...EDITORS],
    href: "/meetings/:meetingId",
    tour: { tourId: "meeting-view", target: "meeting-private-marker" },
    body: `Marking a section private keeps its **contents** off the public agenda while leaving its **title** visible.

So the public sees that a "Personnel — Closed Session" section exists on the agenda, but sees none of the items inside it. That's usually exactly what open-meetings requirements call for: the public is entitled to know the topic was on the agenda without seeing the underlying material.

Individual items inside a public section can also be marked private. Those behave slightly differently — the item title stays visible, but its description, recommended action, summary, and attachments are blanked for anyone not allowed to see them.

Private does not mean hidden from everyone. See "Who can see private content" — the answer surprises people.`,
  },
  {
    id: "private-sections-create",
    title: "Making a section or item private",
    guide: "section-private",
    keywords: ["make private", "mark private", "privacy toggle", "hide from public"],
    phrasings: [
      "keep this negotiation material off the public agenda",
      "where is the padlock toggle",
      "mark one file confidential but leave the memo public",
      "flag an item as closed session",
    ],
    roles: [...ADMINS],
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-section-privacy-toggle" },
    body: `For a **section**: use the :icon:lock: / :icon:unlock: privacy control on the section in the meeting editor. Admins and Superusers can do this; Staff cannot.

For an **individual item**: use the private toggle in the item editor. For a single **attachment**: each file in the attachments list has its own private toggle, so you can attach a public cover memo and a private exhibit to the same item.

Set privacy before publishing where you can. Toggling a section private after the agenda has been public doesn't retrieve anything already downloaded.

Private content is marked with a red **PRIVATE** tag everywhere it appears in the app, so you can scan an agenda and see the boundary at a glance. The publish checklist also lists every public and private attachment side by side.`,
  },
  {
    id: "private-sections-visibility",
    title: "Who can see private content",
    keywords: ["who sees private", "can staff see", "board members private", "permissions private"],
    phrasings: [
      "can I hide something from the board as well",
      "does a staff member see closed session material",
      "who actually reads the private items",
      "I need to keep a document from certain board members",
    ],
    roles: [...EDITORS],
    body: `Private content is visible to **Superusers, Admins, Board Presidents, and Board Members**. It is hidden from **Staff**, Readers, and the public.

Two consequences that catch people out.

Board members see everything marked private. "Private" here means "not public" — it is not a way to keep material from the board. There is no board-invisible content in the app.

**Staff cannot see private content, even on items they created themselves**, once the meeting is published. Before publishing, a staff member can see private attachments on their own items so they can manage their work; after publishing, their view drops to the same as a member of the public.

If material must not reach the whole board, it does not belong in the agenda system.`,
  },
  {
    id: "delete-section",
    title: "Deleting a section",
    keywords: ["delete section", "remove section"],
    phrasings: [
      "get rid of a heading we do not use",
      "remove a whole part of the agenda",
      "what happens to the items if I delete their heading",
    ],
    roles: [...ADMINS],
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-section-delete" },
    body: `Use the :icon:trash: delete control on the section. Available to Admins and Superusers.

Deleting a section deletes the items inside it. If you want to keep those items, move them to another section first — each item has a **Move** option in its editor that can send it to a different section or even a different meeting.

Remaining sections renumber automatically.

If you're clearing out a template section your district never uses, consider editing the template instead (Settings → Templates) so it stops appearing on future meetings rather than deleting it every month.`,
  },
  {
    id: "add-item",
    title: "Adding an agenda item",
    guide: "add-item",
    keywords: ["add item", "new item", "agenda item", "wizard"],
    phrasings: [
      "put something on the agenda",
      "add a bid approval to the meeting",
      "a principal wants an item added",
      "why can I not add anything to the closed session part",
    ],
    roles: [...EDITORS],
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-add-item" },
    body: `Use the :icon:plus: **Add Item** button in the meeting editor toolbar, then choose which section it belongs to. Superusers, Admins, and Staff can all add items.

Staff have one restriction: they can only add items to **public** sections. Private sections are closed to them.

The Add Item wizard walks through title, description, recommended action, and attachments in one pass. You can also create a bare item and fill it in later from the item editor.

New items start as **Draft**. An item stays Draft until an Admin or Superuser marks it Ready — Staff can create and edit items but cannot mark their own work ready to publish.`,
  },
  {
    id: "item-draft-ready",
    title: "Draft and Ready item status",
    keywords: ["ready to publish", "item status", "draft item", "mark ready", "toggle"],
    phrasings: [
      "what does the ready checkmark on an item do",
      "I cannot mark my own item ready",
      "the publish checklist says items are still draft",
      "does a draft item still print on the agenda",
    ],
    roles: [...EDITORS],
    href: "/meetings/:meetingId/items/:itemId",
    tour: { tourId: "edit-item", target: "item-status-toggle" },
    body: `Each agenda item carries its own Draft / :icon:check: Ready toggle, separate from the meeting's status. It tracks whether the item is finished, not whether it's visible.

**Only Admins and Superusers can move an item to Ready.** Anyone who can edit the item — including the Staff member who created it — can move it back to Draft. That asymmetry is intentional: staff prepare items, admins sign them off.

The publish checklist counts how many items are still Draft and warns you before publishing. It doesn't block: you can publish a meeting with Draft items, and they appear on the agenda as they are.

Use it as a preparation signal within your team, not as a visibility control.`,
  },
  {
    id: "move-item",
    title: "Moving an item to another section or meeting",
    guide: "move-copy-item",
    keywords: ["move item", "wrong section", "next meeting", "defer", "postpone", "transfer"],
    phrasings: [
      "this item belongs under action not consent",
      "push an item to next month",
      "the board tabled this until a later meeting",
      "I put something in the wrong place on the agenda",
    ],
    roles: [...ADMINS],
    href: "/meetings/:meetingId/items/:itemId",
    tour: { tourId: "edit-item", target: "item-save" },
    body: `Open the item and use the **Move** button next to Save. Admins and Superusers only.

You can move an item to a different section in the same meeting, or to a different meeting entirely. Its description, recommended action, and attachments travel with it.

Moving to a future meeting is the clean way to defer an item — better than deleting and recreating it, which loses the attachments and their AI-generated descriptions.

Within a section, reorder items by dragging rather than moving.

One caution when moving between public and private sections: the item's own privacy flag doesn't change automatically. An item moved from a private section into a public one becomes visible unless you mark the item itself private.`,
  },
  {
    id: "copy-item",
    title: "Copying an item to another meeting",
    keywords: ["copy item", "duplicate item", "reuse item", "recurring item", "next meeting", "copy to"],
    phrasings: [
      "we approve this same item every month",
      "duplicate an item onto a future agenda",
      "reuse a standing report on the next agenda",
    ],
    roles: [...ADMINS],
    href: "/meetings/:meetingId/items/:itemId",
    tour: { tourId: "edit-item", target: "item-copy" },
    body: `Open the item and use the **Copy** button next to Save. Admins and Superusers only, and only once the meeting has been published — before that, use Move instead.

Copying makes a full duplicate — description, recommended action, board summary, and attachments — in a section you pick on a different Draft or Review meeting. The original item and its meeting are left exactly as they were.

The copy always starts as Draft, even if the original was marked Ready, so it goes through the same review as any new item.

Copying a Drive-backed attachment makes an independent file in the destination meeting's folder, not a shared reference — editing or deleting one copy never touches the other.`,
  },
  {
    id: "search-agenda-items",
    title: "Searching within an agenda",
    keywords: ["search", "find item", "keyword", "long agenda"],
    phrasings: [
      "find one item on a sixty item agenda",
      "filter the agenda while I am editing it",
      "jump to the bid item without scrolling",
    ],
    roles: [...EDITORS],
    requiresPro: true,
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "edit-search" },
    body: `The :icon:search: search bar above the section list filters the agenda to items whose titles match what you type. Sections with no matches drop out of view, so a sixty-item agenda narrows to the one item you're after.

Clear the search box to bring the full agenda back. Searching doesn't change the agenda, only what you're looking at.

This searches the meeting you have open. To search across meetings — "when did we last approve this vendor" — use the Archive's keyword search instead, which covers every published meeting.`,
  },
  {
    id: "consent-agenda",
    title: "Building a consent agenda and its motion",
    guide: "consent-agenda",
    keywords: [
      "consent",
      "consent agenda",
      "block vote",
      "routine items",
      "omnibus",
      "consent action",
      "generate motion",
      "block motion",
    ],
    phrasings: [
      "group the routine items into one vote",
      "our board adopts bills and minutes as a block",
      "one motion covering several items",
      "set up an omnibus vote",
      "draft one motion covering the whole consent section",
      "write the block motion for me",
    ],
    roles: [...ADMINS],
    href: "/meetings/:meetingId/edit",
    tour: { tourId: "edit-meeting", target: "section-motion" },
    body: `A consent agenda groups routine items — minutes approval, bills, personnel actions — so the board adopts them in a single vote instead of one at a time.

Build it as a normal section containing those items, then put the combined motion on the **section's** recommended action rather than on each item. That's what appears on the agenda as the motion to be read. Items stay individually visible under the section, so the public can see exactly what was adopted as a block.

On the paid plan, :icon:sparkles: **Generate motion** in the section's options drafts that combined motion from the titles and recommended actions of the items inside it, and writes it to the section's recommended action.

Read it before you use it. It will name specific vendors, amounts, and individuals pulled from your items — usually correct and appropriate for a motion read into the record, but exactly the kind of detail worth checking. If the wording doesn't suit your board's convention, edit it: the phrasing your board is used to hearing matters more than the phrasing the AI chose.`,
  },

  // ── Permission questions ───────────────────────────────────────────────
  {
    id: "why-cant-i-publish",
    title: "Why can't I publish, create, or delete a meeting?",
    keywords: ["can't publish", "no publish button", "missing button", "permission", "why can't i"],
    phrasings: [
      "the publish option is greyed out for me",
      "I do not see a new meeting button",
      "the tools menu is missing options my colleague has",
      "who do I ask for more access",
    ],
    roles: ["ADMIN", "STAFF"],
    body: `Creating, publishing, unpublishing, and deleting meetings are **Superuser-only**. If you're an Admin or Staff member, those controls aren't hidden from you by mistake — your role doesn't include them.

As an **Admin** you can do everything inside a meeting: add, edit and delete items, manage attachments, mark items Ready, and see all private content. You can download the Public Agenda, Board Agenda, and packets. What you can't do is create the meeting, change its status, or reach Settings.

As **Staff** you can add and edit your own items in public sections.

If you need meeting-level control, ask your district's Superuser — usually the board secretary or superintendent's assistant. Settings → Users shows who holds which role, though only a Superuser can open that page.`,
  },
  {
    id: "staff-what-can-i-do",
    title: "What Staff can and can't do",
    keywords: [
      "staff",
      "my items",
      "can't see",
      "missing items",
      "restricted",
      "staff can't see",
      "missing attachment",
      "disappeared",
      "not showing",
    ],
    phrasings: [
      "the agenda looks almost empty to me",
      "I cannot see items my coworker added",
      "my item disappeared once the meeting went public",
      "what am I allowed to do as a staff member",
      "a file I uploaded vanished for me",
      "my teacher cannot open the document she attached",
    ],
    roles: ["STAFF", "ADMIN", "SUPERUSER", "PLATFORM_ADMIN"],
    body: `Staff access is deliberately narrow, and three rules surprise people.

**Public sections only.** Staff can create items in public sections. Private sections are closed to them entirely.

**Own items only.** On a Draft or Review meeting, a Staff member sees only the items they created — not their colleagues'. An agenda that looks nearly empty to a staff member may be full for an admin.

**Published meetings reset the view.** Once a meeting is published, Staff see it the same way the public does: all non-private items, and no private content at all — including on items they created themselves.

That last rule is behind almost every "my attachment vanished" report. Before publishing, a staff member can see private attachments on their own items so they can manage their work; the moment the meeting publishes, that exception ends. Nothing is lost — it's still there for admins and the board. If a staff member needs ongoing access to a document, it shouldn't be marked private.

Staff can edit and delete their own items and mark them back to Draft, but cannot mark anything Ready to publish. That's an Admin action.`,
  },
];
