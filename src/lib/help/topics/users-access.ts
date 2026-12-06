import type { HelpTopic } from "@/lib/help/types";

const EDITORS = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "STAFF"] as const;
const SUPERUSERS = ["PLATFORM_ADMIN", "SUPERUSER"] as const;

/**
 * Users, roles, and sign-in — audit area K.
 *
 * The roles topic is the one an admin reaches for most: assigning the wrong
 * role is the single easiest way to expose private board material.
 */
export const USER_ACCESS_TOPICS: HelpTopic[] = [
  {
    id: "roles-explained",
    title: "What each role can do",
    keywords: ["roles", "permissions", "superuser", "admin", "staff", "board member", "reader", "who can"],
    phrasings: [
      "what is the difference between admin and superuser",
      "which role should I give the superintendent",
      "does a reader see closed session material",
      "what level of access does each person need",
    ],
    roles: [...EDITORS],
    href: "/admin/users",
    tour: { tourId: "settings-users", target: "users-permissions-ref", openTrigger: "users-permissions-ref" },
    body: `Seven roles, in order of access:

**Superuser** — everything: create, publish and delete meetings, manage users and settings. Usually the board secretary.

**Admin** — full control of agenda content and private material, but cannot create, publish or delete meetings, and has no Settings access.

**Staff** — adds items to public sections. Sees only their own items before publishing, and no private content.

**Board President** — views Review meetings and all private content. Not drafts.

**Board Member** — views private content, and Review meetings when your district sets "Who sees a meeting in Review" to all board members. Not drafts.

**Reader** — published meetings only, identical to a member of the public.

The line that matters: Admin and above, plus board roles, see private content. Staff and Reader never do.`,
  },
  {
    id: "add-user",
    title: "Adding someone to your district",
    guide: "add-user",
    keywords: ["add user", "invite", "new person", "onboard", "account", "give access"],
    phrasings: [
      "get a new board member into the system",
      "give the business manager access",
      "a new principal needs to add items",
      "set up an account for someone",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/users",
    tour: { tourId: "settings-users", target: "users-add-btn" },
    body: `Settings → Users → **Add User**. Enter their name, email, and role. They can sign in immediately — there's no separate invitation to accept.

Adding someone doesn't notify them. Send them a sign-in link afterwards, or they won't know the account exists.

Pick the role deliberately. The difference between Staff and Board Member is the difference between seeing no private content and seeing all of it, and it's set here with a dropdown. A new staff member added as a Board Member by accident can read every closed-session document in the district.

Roles can be changed later from the same page, with no need to recreate the account.`,
  },
  {
    id: "change-role",
    title: "Changing someone's role",
    guide: "change-role",
    keywords: ["change role", "promote", "demote", "wrong role", "permissions changed"],
    phrasings: [
      "someone has the wrong level of access",
      "a board member became a staff member",
      "upgrade someone to superuser",
      "take private access away from a person",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/users",
    tour: { tourId: "settings-users", target: "users-role-col" },
    body: `Change the role in the dropdown next to their name on Settings → Users. It takes effect immediately — no re-invitation, no reset.

Access changes both ways. Promoting someone to a board role gives them access to every private section on every meeting, past and present, not just future ones. Demoting removes it just as completely.

Worth a moment's thought when someone leaves a role mid-year. A board member who becomes a staff member keeps their account but should lose private access — changing the role is what does that.

You cannot remove the last Superuser's role. The app blocks it so a district can't lock itself out.`,
  },
  {
    id: "magic-link",
    title: "Sending someone a sign-in link",
    guide: "magic-link",
    keywords: ["magic link", "login link", "can't sign in", "password", "send login", "locked out", "QR code", "scan"],
    phrasings: [
      "a board member cannot log in",
      "reset a password",
      "the sign in email never arrived",
      "send everyone a fresh login for the new year",
      "the link says it expired",
      "scan a sign in code from a tablet",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/users",
    tour: { tourId: "settings-users", target: "users-login-btn" },
    body: `Settings → Users → the **Send Login** button next to a user. You can **email** a one-time sign-in link, **copy** a message with the link, or **show a QR code** they can scan with a phone or tablet — useful when they are in the room and email would be a hassle. There are no passwords to reset — this is how people get in.

Links **expire after 24 hours and work only once.** A board member who tries yesterday's email will fail; send a fresh one rather than troubleshooting.

Most "I can't sign in" reports are one of three things: an expired link, the email landing in spam, or the person using a different address than the one on their account. Check the email on their user record first — the app supports a primary and secondary address, and people sign in with whichever you sent to.

**Send to all** issues fresh links to everyone at once, which is how most districts start a new board year.`,
  },
  {
    id: "remove-user",
    title: "Removing someone",
    keywords: ["delete user", "remove access", "left the district", "offboard", "revoke"],
    phrasings: [
      "a board member's term ended",
      "someone left the district and still has access",
      "take an account away",
      "what happens to items created by someone I delete",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/users",
    tour: { tourId: "settings-users", target: "users-delete-btn" },
    body: `Settings → Users → the :icon:trash: **Delete** control next to the person. This cannot be undone; their account is removed and they lose access immediately.

The last Superuser cannot be deleted — the app blocks it so a district can't lock itself out.

Agenda items a departing staff member created stay on their meetings. Deleting the account removes the person, not their work.

When a board member's term ends, removing them is what actually revokes access to private material. An account left in place keeps working indefinitely — nothing expires on its own. Make offboarding part of the routine at the end of each board year, alongside the new-member additions.`,
  },
  {
    id: "two-emails",
    title: "Primary and secondary email addresses",
    keywords: ["second email", "two emails", "changed email", "personal email", "alternate"],
    phrasings: [
      "a board member wants links at their home address",
      "someone changed their school email",
      "can one person have two addresses",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/users",
    tour: { tourId: "settings-users", target: "users-emails-col" },
    body: `Each user can hold two addresses — typically a district address and a personal one. Both work for signing in, which is useful for board members who don't check a district inbox.

Edit them inline on Settings → Users.

This is the fix when a staff member changes their district email: update the address rather than creating a second account. A duplicate account splits their agenda items across two identities and confuses who created what.

If someone reports that a sign-in link never arrived, confirm which of their two addresses you sent it to before resending.`,
  },
  {
    id: "who-can-see-what",
    title: "Who can see a meeting before it's published",
    keywords: ["draft visibility", "who sees drafts", "before publishing", "preview", "early access"],
    phrasings: [
      "stop board members seeing a draft agenda",
      "a draft appeared on a board member's dashboard",
      "let the whole board preview an agenda early",
      "who is looking at the agenda while I build it",
    ],
    roles: [...EDITORS],
    body: `A **Draft** meeting is visible to Superusers, Admins, and Staff — Staff seeing only their own items. **The board does not see drafts**, either role, at any date. Draft is the working state for the people writing the agenda.

A **Review** meeting is visible to Superusers, Admins and Staff — the same people who see it in Draft — plus Board Presidents always, and regular board members when your district sets "Who sees a meeting in Review" (Settings → Meeting Tools) to all board members.

Nobody outside the district sees either. The public and Readers see published meetings only.

So there are two ways to put an agenda in front of the board before the public sees it, and both are a decision somebody makes rather than something that happens on a timer:

- **Move it to Review**, and set the audience to match who should read it.
- **Publish it with a public-visibility delay.** A published meeting is visible to every signed-in user immediately — the delay only holds back unauthenticated visitors. Good for a fortnight-out preview.

If a board member says they cannot find an agenda you are still working on, that is working as intended — move it to Review when it is ready for them.`,
  },
  {
    id: "board-year-checklist",
    title: "Starting a new board year",
    keywords: ["new board", "election", "annual", "onboarding", "new members", "term"],
    phrasings: [
      "we just had an election",
      "what do I do after the reorganisation meeting",
      "onboard the new board members",
      "annual housekeeping for accounts",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/users",
    tour: { tourId: "settings-users", target: "users-add-btn" },
    body: `The routine most districts follow after an election or reorganisation:

1. **Remove departing members.** Accounts don't expire — an outgoing member keeps private access until deleted.
2. **Add incoming members** with the Board Member role, or Board President for the chair.
3. **Check the president.** Only Board President sees Review meetings; if your chair changed, this needs updating or they'll lose their preview.
4. **Send to all** to issue fresh sign-in links to everyone at once.
5. **Review Staff accounts** for anyone who has changed job.

Step 1 is the one that gets skipped, and it's the one with consequences: a former board member with a live account can still read every private section in the district.`,
  },
  {
    id: "dashboard-active-users",
    title: "Who has been in the app since yesterday",
    keywords: ["active", "avatars", "circles", "initials", "yesterday", "last seen", "signed in today"],
    phrasings: [
      "what do the avatar circles on the dashboard mean",
      "who has been using the site since yesterday",
      "see who was active in the app today",
      "the little initials next to next meeting",
    ],
    roles: [...SUPERUSERS],
    href: "/dashboard",
    body: `On the Dashboard, Superusers see a row of initials next to **Next meeting**: people who have used the app yesterday or today. Hover a circle for the name. If more than five people have been in, a **+N** circle opens the rest.

This is presence in the app — signing in or clicking around — not a record of who opened a particular agenda. Someone who only read a printed packet or an emailed PDF will not appear. The same last-active signal is on Settings → Users.`,
  },
];
