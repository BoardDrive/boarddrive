/**
 * Role-based permission checks for BoardDrive Agenda.
 *
 * Role hierarchy (highest → lowest privilege):
 *   SUPERUSER    — Full system access: CRUD meetings, manage users, settings, AI prompts
 *   ADMIN        — Edit/delete agenda items, mark Ready to Publish (no meeting CRUD or admin settings)
 *   STAFF        — Create items in public sections; edit/delete + VIEW only own items on non-PUBLISHED meetings. On PUBLISHED meetings, view is reader-equivalent (no private content, no AI).
 *   BOARD_PRESIDENT — View review meetings, view private sections/attachments (no drafts)
 *   (Review is also visible to SUPERUSER/ADMIN/STAFF — see canViewReviewMeeting)
 *   BOARD_MEMBER — View private sections/attachments; review meetings when the district's reviewPreviewAudience says so (no drafts)
 *   READER       — Authenticated read-only access to published meetings only; same view as PUBLIC.
 *   PUBLIC       — View published, non-private content only (no authentication required)
 *
 * NOTE: READER is intentionally absent from every allow-list below so it falls
 * through to "no" everywhere — by design, READER's content visibility is
 * identical to PUBLIC. Status-level access (no DRAFT/REVIEW) is enforced in
 * `src/lib/db/queries.ts`.
 */
import { Role } from "./types";
import { canPreviewReviewMeeting, type ReviewPreviewAudience } from "./review-preview";

interface SessionUser {
  id: string;
  role: Role;
}

// Meeting-level permissions — all require PLATFORM_ADMIN or SUPERUSER role
const isTopAdmin = (user: SessionUser | null): boolean =>
  user?.role === "PLATFORM_ADMIN" || user?.role === "SUPERUSER";

/**
 * Who may add, rename, reindex, or delete documents in the policy library.
 * Searching it is open to every authenticated member (see requirePolicyReader),
 * but curating what the board treats as its policy of record is not.
 */
export const canManagePolicies = isTopAdmin;

/**
 * Who may run or read the AI reviews of an agenda: Quality Review and the
 * targeted item reviews (Legal, Learning, Contract, Board questions). They are
 * the closed-session exceptions in `ai-privacy.ts` — they send private sections,
 * items and attachments to the model — so the audience for what they produce is
 * held to the district's superusers, at the trigger and at every read.
 */
export const canUseAiReviews = isTopAdmin;

/** The role list `requireRole()` wants for the same rule — see `canUseAiReviews`. */
export const AI_REVIEW_ROLES = ["PLATFORM_ADMIN", "SUPERUSER"] as const;

/**
 * Who may have the phone briefing call them: the board and the admins who run
 * the meeting. The briefing reads the Private note and private attachments
 * aloud to whoever answers the number, so it is held to the audiences those
 * are written for. STAFF is out. PLATFORM_ADMIN is left off on purpose: it has
 * no real user row to hold a phone number or own a call.
 */
export const PHONE_BRIEFING_ROLES = ["SUPERUSER", "ADMIN", "BOARD_PRESIDENT", "BOARD_MEMBER"] as const;

export function canUsePhoneBriefing(role: string | null | undefined): boolean {
  return (PHONE_BRIEFING_ROLES as readonly string[]).includes(role ?? "");
}

/**
 * Who may ask questions about an attachment in the file viewer ("Ask this
 * document"). Everyone who works on or reads the board's material: STAFF is
 * in, because what a person can ask about is bounded by the files they can
 * already open (src/lib/attachments/attachment-access.ts), not by this list.
 * READER is out, as it is out of every AI surface. PLATFORM_ADMIN has no real
 * user row to stand behind the disclosure record.
 */
export const DOCUMENT_CHAT_ROLES = ["SUPERUSER", "ADMIN", "STAFF", "BOARD_PRESIDENT", "BOARD_MEMBER"] as const;

export function canAskDocuments(role: string | null | undefined): boolean {
  return (DOCUMENT_CHAT_ROLES as readonly string[]).includes(role ?? "");
}

/**
 * Who may connect an external AI assistant (Grok, via services/mcp-server) to
 * their account. Same audience as the phone briefing, for the same reason: the
 * connector reads the Private note and private attachments' descriptions, and
 * those are written for the board and the admins who run the meeting. STAFF is
 * out. PLATFORM_ADMIN has no user row to own a token.
 */
export const MCP_CONNECTOR_ROLES = ["SUPERUSER", "ADMIN", "BOARD_PRESIDENT", "BOARD_MEMBER"] as const;

export function canUseMcpConnector(role: string | null | undefined): boolean {
  return (MCP_CONNECTOR_ROLES as readonly string[]).includes(role ?? "");
}

/** Days after the meeting date that the board can still play the podcast or request a review call. */
export const BOARD_AUDIO_WINDOW_DAYS = 7;

/**
 * Whether a board member can still use the podcast and the review call for a
 * meeting held on `meetingDate` (YYYY-MM-DD): through the seventh day after it.
 * Editors are not bound by this.
 */
export function boardAudioWindowOpen(meetingDate: string, now: Date = new Date()): boolean {
  const [y, m, d] = meetingDate.split("-").map(Number);
  if (!y || !m || !d) return true;
  const last = new Date(y, m - 1, d + BOARD_AUDIO_WINDOW_DAYS, 23, 59, 59, 999);
  return now.getTime() <= last.getTime();
}

/**
 * Who may be phoned about a meeting held on `meetingDate`. Nobody is, once it
 * is more than a week old (`boardAudioWindowOpen`) — editors included, because
 * the briefing is a preparation and follow-up aid, not an archive search. Within
 * the week, the per-meeting "AI Agent Review Call" switch (Tools menu) governs
 * the board's access only; superusers and admins, who run the meeting and own
 * the switch, can be called whatever it says.
 */
export function canCallAboutMeeting(
  role: string | null | undefined,
  phoneBriefingVisibleToBoard: boolean | null | undefined,
  meetingDate: string
): boolean {
  if (!canUsePhoneBriefing(role)) return false;
  if (!boardAudioWindowOpen(meetingDate)) return false;
  if (role === "BOARD_PRESIDENT" || role === "BOARD_MEMBER") {
    return phoneBriefingVisibleToBoard !== false;
  }
  return true;
}

/**
 * Whether a meeting's status lets this role be phoned about it: the agenda the
 * call reads is only ever one the caller could open in the app.
 *
 * PUBLISHED is open to every phone-briefing role (the other rules in
 * `canCallAboutMeeting` still apply). REVIEW is the superusers who run the
 * meeting plus whichever board members the district's `reviewPreviewAudience`
 * admits, the same people `canPreviewReviewMeeting` lets open it. DRAFT and
 * ARCHIVED have no briefing for anyone: a call is about an agenda that has
 * been put in front of someone, and a draft has not been yet.
 */
export function canCallAboutMeetingStatus(
  role: string | null | undefined,
  status: string,
  audience: ReviewPreviewAudience
): boolean {
  if (status === "PUBLISHED") return true;
  if (status === "REVIEW") {
    return role === "SUPERUSER" || canPreviewReviewMeeting(role as Role | null | undefined, audience);
  }
  return false;
}

/**
 * The meeting statuses this role may be phoned about, for surfaces that decide
 * once per page which meetings get a Call tile. Same rule as
 * `canCallAboutMeetingStatus`, evaluated for each status that can have a
 * briefing (DRAFT and ARCHIVED never do).
 */
export function phoneBriefingStatuses(
  role: string | null | undefined,
  audience: ReviewPreviewAudience
): ("REVIEW" | "PUBLISHED")[] {
  return (["REVIEW", "PUBLISHED"] as const).filter((status) =>
    canCallAboutMeetingStatus(role, status, audience)
  );
}

export const canCreateMeeting = isTopAdmin;
export const canEditMeeting = isTopAdmin;
export const canDeleteMeeting = isTopAdmin;
export const canPublishMeeting = isTopAdmin;

/**
 * Who may see a meeting that is still in DRAFT: the people who write the
 * agenda, and nobody else. **Neither board role is here.**
 *
 * DRAFT is the working state. Showing an agenda to the board before the public
 * is a decision somebody makes, and there are two ways to make it — move the
 * meeting to REVIEW (`reviewPreviewAudience` chooses president-only or the
 * whole board), or publish it and hold the PUBLIC back with
 * `publicViewDelayHours`, since a published meeting is visible to every
 * signed-in user immediately. Both are deliberate acts, which is the property
 * that keeps unfinished agendas out of the board's hands.
 *
 * Note this is DRAFT specifically, not "may see unpublished content". Board
 * roles still see REVIEW meetings, so callers that gate a whole query on
 * "is there any unpublished status this user can see" must ask this AND
 * `canPreviewReviewMeeting` — see `getDashboardMeetings` and the sidebar feed.
 */
/**
 * Who may open the agenda editor and the item editor — the people
 * `canViewDraftMeeting` admits. The role list `requireRole()` and the editor
 * loaders want, kept here so the client bounce and the edit-data gate cannot
 * drift apart.
 */
export const AGENDA_EDITOR_ROLES: readonly Role[] = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "STAFF"];

export function canViewDraftMeeting(user: SessionUser | null): boolean {
  if (!user) return false;
  return isTopAdmin(user) || user.role === "ADMIN" || user.role === "STAFF";
}

/**
 * Who may see a meeting that is in REVIEW: the people who write the agenda,
 * plus whoever the district shares the preview with.
 *
 * Two axes, unioned. The agenda writers see REVIEW because they see the
 * meeting at every other stage and a status they can set is not one that
 * should hide it from them. The board's half is the district's choice —
 * `audience` is `reviewPreviewAudience`, resolved server-side, and it decides
 * only whether BOARD_MEMBER joins BOARD_PRESIDENT.
 *
 * READER and anonymous callers fall out at `false` without a special case,
 * since neither axis admits them — the same "absent from every allow-list"
 * property the rest of this module relies on.
 *
 * This is THE rule for REVIEW. Every surface that can serve or name a review
 * meeting asks it: the detail gate, the list gates, the dashboard and the
 * sidebar feed. A caller answering it locally is how the dashboard and
 * `/api/meetings` came to disagree about whether staff see a review meeting.
 */
export function canViewReviewMeeting(
  user: SessionUser | null,
  audience: ReviewPreviewAudience
): boolean {
  return canViewDraftMeeting(user) || canPreviewReviewMeeting(user?.role, audience);
}

// Whether a user may read minutes that have not been approved yet.
//
// Unapproved minutes are working notes rather than a public record — they can
// carry closed-session detail that never survives into the approved version —
// so they stay with the roles that actually produce them. Everyone else waits
// for approval, at which point the normal meeting-visibility rules apply.
export function canViewUnapprovedMinutes(user: SessionUser | null): boolean {
  if (!user) return false;
  return isTopAdmin(user) || user.role === "ADMIN";
}

// Section-level permissions
export function canViewPrivateSection(user: SessionUser | null): boolean {
  if (!user) return false;
  return isTopAdmin(user) || user.role === "ADMIN" || user.role === "BOARD_PRESIDENT" || user.role === "BOARD_MEMBER";
}

// Item-level permissions
export function canCreateItem(user: SessionUser | null, sectionIsPrivate: boolean): boolean {
  if (!user) return false;
  if (isTopAdmin(user) || user.role === "ADMIN") return true;
  if (user.role === "STAFF" && !sectionIsPrivate) return true;
  return false;
}

export function canEditItem(user: SessionUser | null, itemCreatedBy: string | null): boolean {
  if (!user) return false;
  if (isTopAdmin(user) || user.role === "ADMIN") return true;
  if (user.role === "STAFF" && itemCreatedBy === user.id) return true;
  return false;
}

export function canDeleteItem(user: SessionUser | null, itemCreatedBy: string | null): boolean {
  if (!user) return false;
  if (isTopAdmin(user) || user.role === "ADMIN") return true;
  if (user.role === "STAFF" && itemCreatedBy === user.id) return true;
  return false;
}

export function canAdvanceItemStatus(
  user: SessionUser | null,
  itemCreatedBy: string | null,
  _fromStatus: string,
  toStatus: string
): boolean {
  if (!user) return false;
  // SUPERUSER / PLATFORM_ADMIN / ADMIN can mark items as ready; anyone who can edit can revert to draft
  if (toStatus === "READY_TO_PUBLISH") return isTopAdmin(user) || user.role === "ADMIN";
  if (isTopAdmin(user) || user.role === "ADMIN") return true;
  if (user.role === "STAFF" && itemCreatedBy === user.id) return true;
  return false;
}

// Attachment permissions
export function canAddAttachment(user: SessionUser | null, itemCreatedBy: string | null): boolean {
  return canEditItem(user, itemCreatedBy);
}

export function canViewPrivateAttachment(user: SessionUser | null): boolean {
  return canViewPrivateSection(user);
}

// Whether a user may send closed-session content to the AI vendor, overriding
// the default that private sections/items are never processed.
//
// This is the highest-risk switch in the attachment flow — the one place a
// human can deliberately route discipline or special-education material to a
// third party — so it is scoped to the roles that already administer agendas,
// NOT to canViewPrivateSection (which includes board members, who read private
// content but do not manage it). Every use is written to disclosureLog with
// the acting user's id.
export function canOverrideAiConsent(user: SessionUser | null): boolean {
  if (!user) return false;
  return isTopAdmin(user) || user.role === "ADMIN";
}

// Per-item visibility for private attachments. Adds a STAFF "creator exception":
// a STAFF user may view private attachments on items they created, but only on
// non-PUBLISHED meetings (where they need to manage their own work). On
// PUBLISHED meetings STAFF view is reader-equivalent: no private content,
// even on their own items.
export function canViewPrivateAttachmentForItem(
  user: SessionUser | null,
  ctx: {
    itemCreatedBy: string | null;
    itemIsPrivate: boolean;
    sectionIsPrivate: boolean;
    meetingStatus?: string;
  }
): boolean {
  if (!user) return false;
  if (canViewPrivateSection(user)) return true;
  if (
    user.role === "STAFF" &&
    !ctx.sectionIsPrivate &&
    !ctx.itemIsPrivate &&
    ctx.itemCreatedBy === user.id &&
    ctx.meetingStatus !== "PUBLISHED"
  ) {
    return true;
  }
  return false;
}

// Whether `createdBy` (the authoring user's id) belongs in a payload sent to
// this user. It exists to drive canEditItem/canDeleteItem in the editing
// surfaces, so only roles that can act on an item need it. Viewer-only roles
// (PUBLIC, READER, and the board roles) have no use for it, and shipping it
// hands anonymous visitors a staff user id per agenda item.
export function canSeeItemAuthor(user: SessionUser | null): boolean {
  if (!user) return false;
  return isTopAdmin(user) || user.role === "ADMIN" || user.role === "STAFF";
}

// Whether a user can view a specific agenda item.
// Rule: STAFF on non-PUBLISHED meetings can only see items they created.
// On PUBLISHED meetings STAFF sees all non-private items (reader-equivalent).
// Everyone else: visibility is decided by section/meeting checks upstream;
// this returns true so the caller can keep their existing logic.
export function canViewItem(
  user: SessionUser | null,
  item: { createdBy: string | null },
  meetingStatus: string
): boolean {
  if (!user || user.role !== "STAFF") return true;
  if (meetingStatus === "PUBLISHED") return true;
  return item.createdBy === user.id;
}

// Filter sections based on user permissions.
//
// Private sections still appear in the list (so their titles are visible on the
// public agenda) but their items array is cleared for unauthorized users, and
// their own body text (description, motion) is blanked — the title is the only
// public part of a closed session.
//
// Within public sections, individual items flagged isPrivate are kept (so the
// item title is still visible) but their content fields (description,
// recommendedAction, aiSummary, itemSummary, attachments) are blanked.
//
// Section-level body text follows the same boundary as the rest of this
// function (canViewPrivateSection — top admins, ADMIN, and the two board
// roles):
//   - `motion` is board-only in every surface that renders it (the agenda
//     viewer, the board agenda PDF, the packet), so it is blanked here rather
//     than left in the payload for the client to hide.
//   - `description` is public unless the section is private or the admin
//     flagged it with descriptionIsPrivate.
// Both used to be redacted only in JSX, which meant an anonymous visitor could
// read them straight out of the RSC payload or /api/meetings/[id].
export function filterSectionsForUser<
  T extends {
    isPrivate: boolean;
    items: I[];
    description?: string | null;
    motion?: string | null;
    descriptionIsPrivate?: boolean;
  },
  I extends {
    isPrivate: boolean;
    description?: string | null;
    recommendedAction?: string | null;
    aiSummary?: string | null;
    itemSummary?: string | null;
    attachments?: unknown[];
  }
>(sections: T[], user: SessionUser | null): T[] {
  if (canViewPrivateSection(user)) return sections;
  // Only overwrite keys the caller actually passes — this runs over both
  // Drizzle rows and mapped Section objects, and adding a key that wasn't
  // there changes the shape the caller expects back.
  return sections.map((s) => {
    const redactedMotion = s.motion !== undefined ? { motion: "" } : {};
    const redactedDescription =
      s.description !== undefined && (s.isPrivate || s.descriptionIsPrivate)
        ? { description: "" }
        : {};
    if (s.isPrivate) {
      return { ...s, ...redactedMotion, ...redactedDescription, items: [] as I[] };
    }
    return {
      ...s,
      ...redactedMotion,
      ...redactedDescription,
      items: s.items.map((i) =>
        i.isPrivate
          ? {
              ...i,
              ...(i.description !== undefined ? { description: "" } : {}),
              ...(i.recommendedAction !== undefined ? { recommendedAction: "" } : {}),
              ...(i.aiSummary !== undefined ? { aiSummary: null } : {}),
              ...(i.itemSummary !== undefined ? { itemSummary: null } : {}),
              ...(i.attachments !== undefined ? { attachments: [] } : {}),
            }
          : i
      ),
    };
  });
}

/**
 * May `actorRole` hand a magic sign-in link for a user with `targetRole` to
 * this `delivery`?
 *
 * The axis is where the link GOES, not who the target is — the two deliveries
 * are not the same power:
 *
 *  - `"email"` sends it to an address already on the target's own row, so the
 *    actor never sees it and redeeming it needs the target's inbox. This is
 *    what `/api/admin/users/bulk-magic-link` has always done for every board
 *    member AND superuser in the district, without a role ceiling, for exactly
 *    that reason. A superuser being unable to mail one peer a link while
 *    "send to everyone" mailed that same peer one was an inconsistency, not a
 *    boundary.
 *  - `"copy"` returns the raw link to the actor. Redeeming it produces a full,
 *    durable session as the target — no impersonation banner, nothing
 *    afterwards to show it wasn't them. That is more power than
 *    `/api/platform/impersonate`, which refuses equal-or-higher targets, so it
 *    keeps that ceiling.
 *  - `"copy-no-link"` is the same request with `includeLink: false`: no token
 *    is minted, so what comes back is the admin's own message text plus the
 *    district's public login URL. Nothing privileged crosses, so it carries no
 *    ceiling — it ranks with `"email"`, not with `"copy"`.
 *
 * Shared by the route and the users page so the button and the API cannot
 * drift into showing an action that always 403s.
 *
 * `PLATFORM_ADMIN` is never stored in `users.role` (it is env-only), so a
 * target carrying it is a row that should not exist — refused for both
 * deliveries rather than reasoned about.
 */
export type MagicLinkDelivery = "email" | "copy" | "copy-no-link";

export function canSendMagicLink(
  actorRole: Role | null | undefined,
  targetRole: Role | null | undefined,
  delivery: MagicLinkDelivery
): boolean {
  if (actorRole === "PLATFORM_ADMIN") return true;
  if (actorRole !== "SUPERUSER") return false;
  if (targetRole === "PLATFORM_ADMIN") return false;
  if (delivery !== "copy") return true;
  return targetRole !== "SUPERUSER";
}

/**
 * May `actor` set or replace `target`'s password from Settings → Users?
 *
 * Setting someone's password is the same power as copying a sign-in link for
 * them (see `canSendMagicLink`, `"copy"`): whoever sets it can sign in as that
 * person. So it keeps the same ceiling — a SUPERUSER may set it for anyone
 * below SUPERUSER, never a peer's; a platform admin may set anyone's. Your own
 * password is changed with the current one, from the account menu, not here.
 *
 * Shared by the routes and the users page so the button and the API agree.
 */
export function canSetUserPassword(
  actorRole: Role | null | undefined,
  targetRole: Role | null | undefined
): boolean {
  if (targetRole === "PLATFORM_ADMIN") return false;
  if (actorRole === "PLATFORM_ADMIN") return true;
  if (actorRole !== "SUPERUSER") return false;
  return targetRole !== "SUPERUSER";
}

/**
 * May `actor` change `target`'s sign-in addresses (`email` / `secondaryEmail`)?
 *
 * An address on the row is where a sign-in link for that person lands — the
 * self-service login form and the admin magic-link "email" delivery both
 * match on `email OR secondaryEmail`. Rewriting a peer superuser's address to
 * one you control and then requesting a link is therefore the same power as
 * the `"copy"` delivery above: a full, durable session as them with no
 * impersonation banner. It keeps the same ceiling — a SUPERUSER may edit their
 * own addresses and those of anyone below SUPERUSER, never a peer's. Platform
 * admins may edit anyone's. A target carrying `PLATFORM_ADMIN` is a row that
 * should not exist and is refused.
 *
 * Shared by `PUT /api/admin/users/[userId]` and the users page.
 */
export function canEditUserEmails(
  actor: { id: string; role: Role | null | undefined },
  target: { id: string; role: Role | null | undefined }
): boolean {
  if (actor.role === "PLATFORM_ADMIN") return target.role !== "PLATFORM_ADMIN";
  if (actor.role !== "SUPERUSER") return false;
  if (target.role === "PLATFORM_ADMIN") return false;
  if (target.id === actor.id) return true;
  return target.role !== "SUPERUSER";
}
