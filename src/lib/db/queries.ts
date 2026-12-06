import { getTenantDb, type TenantDatabase } from "./tenant-db";
import { stripHtml } from "@/lib/minutes-motion";
import {
  meetings,
  sections,
  agendaItems,
  attachments,
} from "./schema";
import { eq, asc, desc, and, sql, lte, lt, gte, inArray, or, exists, not } from "drizzle-orm";
import type { Meeting, MeetingType, MeetingStatus, Role, Section, AgendaItem, Attachment } from "../types";
import {
  canSeeItemAuthor,
  canViewDraftMeeting,
  canViewItem,
  canViewPrivateAttachmentForItem,
  canViewPrivateSection,
  canViewReviewMeeting,
  filterSectionsForUser,
} from "../permissions";
import { getTenantContext, getTenantId } from "../tenant";
import { getTenantSetting, getTenantSettings } from "../settings";
import { isPubliclyVisible, isValidDelayHours } from "../public-visibility";
import { DEFAULT_TIME_ZONE, resolveTimeZone, TIME_ZONE_SETTING_KEY } from "../time-zones";
import {
  parseReviewPreviewAudience,
  REVIEW_PREVIEW_SETTING_KEY,
  DEFAULT_REVIEW_PREVIEW_AUDIENCE,
  type ReviewPreviewAudience,
} from "../review-preview";
import { sanitizeDescription, sanitizeRichTextForStorage } from "../sanitize-description";
import { CANDIDATE_MAX_PAST, CANDIDATE_MAX_UPCOMING } from "../commands/resolve";
import { getFreeReleasedMeetingId } from "@/lib/plan-limits";
import { meetingChronologicalOrder } from "./meeting-order";
import {
  anonymousMayReach,
  effectiveArchiveMode,
  PUBLIC_ARCHIVE_MODE_KEY,
  storedArchiveMode,
  type PublicArchiveMode,
  type PublicSurface,
} from "@/lib/public-archive";

interface QueryUser {
  id: string;
  role: Role;
}

// Shared nested relation config for meeting queries (sections → items → attachments).
// Reused across queryMeetingById, and API routes to avoid duplication.
//
// `htmlContent` is deliberately NOT selected. It holds the entire body of an
// HTML paste — capped at HTML_PASTE_MAX_BYTES, which is 500 kB per attachment —
// and no consumer of this query has ever rendered it: mapSection does not emit
// it, and the agenda PDF does not read it. It used to be fetched anyway "for
// type ergonomics", on the understanding that every route returning this
// payload would remember to strip it. Three routes did not, which is how the
// body of a board-only paste reached callers who could not open the paste
// itself.
//
// Not selecting it fixes both halves at once: a meeting with a few pastes stops
// dragging megabytes out of Postgres on every read of the builder, the item
// editor and the viewer, and a route that forgets to strip it no longer has
// anything to leak. The one path that serves paste bodies,
// /api/attachments/[id]/render, reads the row itself behind a board-only gate.
function meetingWithRelations() {
  return {
    sections: {
      orderBy: [asc(sections.sortOrder)],
      with: {
        items: {
          orderBy: [asc(agendaItems.sortOrder)],
          with: {
            attachments: {
              orderBy: [asc(attachments.sortOrder)],
              columns: { htmlContent: false as const },
            },
          },
        },
      },
    },
  };
}

// Recursively redact `htmlContent` from any attachment row in a meeting tree
// before sending it to a client. Returns a new object — does not mutate.
export function stripHtmlContent<T extends { sections?: unknown }>(meeting: T): T {
  const m = meeting as unknown as {
    sections?: Array<{ items?: Array<{ attachments?: Array<Record<string, unknown>> }> }>;
  };
  if (!m.sections) return meeting;
  return {
    ...meeting,
    sections: m.sections.map((s) => ({
      ...s,
      items: s.items?.map((i) => ({
        ...i,
        attachments: i.attachments?.map(({ htmlContent: _omit, ...rest }) => rest),
      })),
    })),
  } as T;
}

// `podcastScript` is the full generated script (tens of kB) and no meeting
// mapping emits it; the podcast routes read it themselves.
const MEETING_COLUMNS = { podcastScript: false as const };

async function queryMeetingById(db: TenantDatabase, id: string) {
  return db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: MEETING_COLUMNS,
    with: meetingWithRelations(),
  });
}

export { meetingWithRelations };

type MeetingRow = NonNullable<Awaited<ReturnType<typeof queryMeetingById>>>;
type SectionRow = MeetingRow["sections"][number];
type SectionStubRow = typeof sections.$inferSelect;
type SectionRowWithItems = SectionRow;

/**
 * Roles that never see AI-generated content: anonymous, READER, and STAFF on a
 * published meeting (where STAFF view is reader-equivalent). Exported so the
 * summary PDF enforces the same rule the viewer does — it used to gate only
 * board roles and handed AI summaries to exactly the roles this hides them from.
 */
export function hideAiForViewer(user: QueryUser | null, status: MeetingStatus): boolean {
  return (
    !user ||
    user.role === "READER" ||
    (user.role === "STAFF" && status === "PUBLISHED")
  );
}

/** What `mapAgendaItem` sends in place of a real hosted storage key. */
export const CLIENT_STORAGE_KEY_PLACEHOLDER = "stored";

/** One item row with its attachment rows — what `mapAgendaItem` projects. */
type ItemRowWithAttachments = SectionRowWithItems["items"][number];

/**
 * Context an item needs to answer "may this caller see this attachment": the
 * enclosing section's privacy and the meeting's status.
 */
export interface ItemMapContext {
  sectionIsPrivate: boolean;
  meetingStatus: MeetingStatus;
  user: QueryUser | null;
  hideAi: boolean;
}

/** One attachment row as a viewer may receive it. */
type AttachmentRow = ItemRowWithAttachments["attachments"][number];

/**
 * The projection every route that returns attachments to a viewer must use,
 * so none of them can hand out a column this one withholds — `storageKey`
 * (which names the tenant and the file's original, unredacted name) and, for
 * roles that never see AI content, the description and summary.
 */
export function mapAttachmentForViewer(a: AttachmentRow, hideAi: boolean) {
  return {
    id: a.id,
    agendaItemId: a.agendaItemId,
    fileName: a.fileName,
    description: hideAi ? undefined : (a.description || undefined),
    driveFileId: a.driveFileId,
    // The real hosted key never leaves: it ends in the file's ORIGINAL
    // name, because the browser builds it before upload (client-upload.ts)
    // and PII redaction renames only the row's fileName afterwards — so
    // `Ellery_Marcus_referral.pdf` sat under a scrubbed title in every
    // agenda payload, anonymous ones included. It also names the tenant id.
    // Clients only ask whether it is set (fileRef → "hosted", for the
    // external-link test and DocAccess), which the placeholder preserves;
    // bytes are always served through /api/attachments/[id]/file.
    // driveFileId stays: the document viewer embeds Drive's own preview
    // by id for Office files, and the Drive copy carries the redacted name.
    storageKey: a.storageKey ? CLIENT_STORAGE_KEY_PLACEHOLDER : a.storageKey,
    storageProvider: a.storageProvider,
    mimeType: a.mimeType,
    fileSize: a.fileSize,
    sortOrder: a.sortOrder,
    isPrivate: a.isPrivate,
    url: a.url || undefined,
    aiSummary: hideAi ? null : (a.aiSummary ?? null),
  };
}

/**
 * Project ONE agenda item for `user`, applying the private-attachment filter.
 *
 * This is an ALLOWLIST projection on purpose: it names the fields that may
 * leave the server rather than deleting the ones that may not. The item routes
 * used to hand-roll the opposite — a blocklist that dropped `aiSummary` and
 * `description` — which silently kept `htmlContent` (the full body of a
 * board-only HTML paste) and every private attachment row hanging off a public
 * item, and handed both to any authenticated caller. Raw paste content is only
 * ever served by /api/attachments/[id]/render, which gates it board-only.
 *
 * Exported so those routes project through this one function instead of
 * re-deriving the rules; a column added to `attachments` is then invisible to
 * clients until it is named here.
 */
export function mapAgendaItem(
  i: ItemRowWithAttachments,
  { sectionIsPrivate, meetingStatus, user, hideAi }: ItemMapContext,
): AgendaItem {
  // `createdBy` only drives edit/delete checks — withhold it from roles that
  // have nothing to act on, rather than handing out staff user ids.
  const showAuthor = canSeeItemAuthor(user);
  return {
    id: i.id,
    sectionId: i.sectionId,
    title: i.title,
    description: i.description,
    recommendedAction: i.recommendedAction || "",
    recommendedActionType: i.recommendedActionType,
    sortOrder: i.sortOrder,
    status: i.status,
    isPrivate: i.isPrivate,
    createdBy: showAuthor ? (i.createdBy || "") : null,
    aiSummary: hideAi ? null : (i.aiSummary ?? null),
    attachments: i.attachments
      .filter(
        (a) =>
          !a.isPrivate ||
          canViewPrivateAttachmentForItem(user, {
            itemCreatedBy: i.createdBy,
            itemIsPrivate: i.isPrivate,
            sectionIsPrivate,
            meetingStatus,
          })
      )
      .map((a) => mapAttachmentForViewer(a, hideAi)),
  };
}

function mapSection(
  s: SectionRowWithItems,
  meetingStatus: MeetingStatus,
  user: QueryUser | null,
  hideAi: boolean,
): Section {
  return {
    id: s.id,
    meetingId: s.meetingId,
    title: s.title,
    description: s.description || "",
    motion: s.motion || "",
    motionIsReady: s.motionIsReady,
    descriptionIsPrivate: s.descriptionIsPrivate,
    descriptionIsReady: s.descriptionIsReady,
    sortOrder: s.sortOrder,
    isPrivate: s.isPrivate,
    motionSortOrder: s.motionSortOrder,
    items: s.items
      .filter((i) => canViewItem(user, { createdBy: i.createdBy }, meetingStatus))
      .map((i) =>
        mapAgendaItem(i, {
          sectionIsPrivate: s.isPrivate,
          meetingStatus,
          user,
          hideAi,
        })
      ),
  };
}

/**
 * Sanitize the three rich-text fields the agenda viewer injects as HTML, so the
 * browser never has to. The viewer used to call sanitizeDescription() on every
 * description/motion at render time, which pulled sanitize-html (~92 kB gzipped)
 * into the client bundle of a page that anonymous visitors load.
 *
 * Applied ONLY on the viewer read paths — the editor paths keep the raw HTML,
 * since round-tripping stored content through this allowlist would silently
 * drop anything the editor supports but the viewer doesn't render.
 *
 * `recommendedAction` is rendered as text by the viewer and deliberately left
 * alone. `aiSummary` (the Private note — the Board Summary is `itemSummary`,
 * a different field, and the viewer's projection does not carry it) is now
 * TipTap HTML like description/motion, so it gets the same treatment.
 *
 * The editor paths are covered separately by sanitizeSectionForEditor below,
 * which uses a wider allowlist so nothing the editor produced is lost.
 */
function sanitizeSectionForViewer(section: Section): Section {
  return {
    ...section,
    description: section.description ? sanitizeDescription(section.description) : section.description,
    motion: section.motion ? sanitizeDescription(section.motion) : section.motion,
    items: section.items.map((i) => ({
      ...i,
      description: i.description ? sanitizeDescription(i.description) : i.description,
      aiSummary: i.aiSummary ? sanitizeDescription(i.aiSummary) : i.aiSummary,
    })),
  };
}

/**
 * Neutralize rich text on the EDITOR read paths (getMeetingById, which backs
 * the agenda editor, the item detail page, minutes review, and
 * GET /api/meetings/[id]).
 *
 * Those paths deliberately skip sanitizeSectionForViewer so the editor gets
 * back exactly what it can render — but the agenda editor injects description
 * HTML through <DescriptionView> with dangerouslySetInnerHTML, so "exactly
 * what was stored" is a stored-XSS sink whenever the stored bytes are hostile.
 * Writes are sanitized now (see the item and section routes), which stops new
 * payloads; this covers rows that were written before that landed.
 *
 * Uses the storage allowlist rather than the viewer one on purpose: it accepts
 * everything the TipTap editor emits, so an old agenda keeps its headings,
 * blockquotes and alignment while losing anything executable.
 */
function sanitizeSectionForEditor(section: Section): Section {
  return {
    ...section,
    description: sanitizeRichTextForStorage(section.description),
    motion: sanitizeRichTextForStorage(section.motion),
    items: section.items.map((i) => ({
      ...i,
      description: sanitizeRichTextForStorage(i.description),
      aiSummary: sanitizeRichTextForStorage(i.aiSummary),
    })),
  };
}

function mapSectionStub(s: SectionStubRow): Section {
  return {
    id: s.id,
    meetingId: s.meetingId,
    title: s.title,
    description: s.description || "",
    motion: s.motion || "",
    motionIsReady: s.motionIsReady,
    descriptionIsPrivate: s.descriptionIsPrivate,
    descriptionIsReady: s.descriptionIsReady,
    sortOrder: s.sortOrder,
    isPrivate: s.isPrivate,
    motionSortOrder: s.motionSortOrder,
    items: [],
  };
}

/**
 * Single-meeting (detail) visibility gate, mirroring getMeetingById:
 *   - READER sees PUBLISHED only
 *   - REVIEW per `canViewReviewMeeting` — the agenda writers, plus the board
 *     roles the district's Review preview audience admits
 *   - DRAFT requires a draft-capable role, which is administrators and staff
 *     only — no board role (see `canViewDraftMeeting`)
 * Returns true when the meeting must be HIDDEN (respond 404). Exported so the
 * hand-rolled meeting/section/item/attachment/PDF routes enforce exactly the
 * same gate as the canonical query layer instead of re-deriving it (and
 * drifting — e.g. forgetting the REVIEW case).
 *
 * `audience` is required rather than defaulted: the setting is only worth
 * having if every surface that can serve a REVIEW meeting asks the same
 * question, and a default would let a new call site silently opt out. Callers
 * resolve it with `getReviewPreviewAudience()`.
 */
export function meetingHiddenFromViewer(
  status: MeetingStatus,
  user: Pick<QueryUser, "role"> | null,
  audience: ReviewPreviewAudience,
): boolean {
  if (user?.role === "READER" && status !== "PUBLISHED") return true;
  if (status === "REVIEW" && !canViewReviewMeeting(user as QueryUser | null, audience)) {
    return true;
  }
  // ARCHIVED rides with DRAFT, as it already does in every list
  // (visibleStatusesForList). Nothing in the app sets it, but
  // a row that has it was readable here by anyone holding the URL — agenda,
  // public PDF and attachments included — while no list showed it.
  if ((status === "DRAFT" || status === "ARCHIVED") && !canViewDraftMeeting(user as QueryUser | null)) {
    return true;
  }
  return false;
}

/**
 * List visibility gate: PUBLISHED to everyone, REVIEW and DRAFT to whoever the
 * matching predicate admits, READER published-only.
 *
 * Deliberately the same answers as the detail gate above. It used to be
 * stricter on REVIEW — the board audience only, excluding STAFF and ADMIN — so
 * a staff member saw a review meeting on the dashboard and by id, but not in
 * this list. Two gates disagreeing about one status is not a security posture,
 * it is a bug with a comment.
 */
export function meetingVisibleInList(
  status: MeetingStatus,
  user: Pick<QueryUser, "role"> | null,
  audience: ReviewPreviewAudience,
): boolean {
  if (status === "PUBLISHED") return true;
  if (user?.role === "READER") return false;
  if (status === "REVIEW") return canViewReviewMeeting(user as QueryUser | null, audience);
  return canViewDraftMeeting(user as QueryUser | null);
}

/**
 * The complete "may this caller see this meeting at all" gate. Three layers,
 * in order:
 *
 *   1. meetingHiddenFromViewer — the DRAFT/REVIEW/READER status+role gate.
 *   2. the public archive mode — what anonymous visitors may reach at all
 *      (`getPublicArchiveMode()`, checked against `surface`).
 *   3. publicViewDelayHours — the embargo on a PUBLISHED meeting until N hours
 *      before it starts.
 *
 * Layers 2 and 3 only ever apply to anonymous callers, so an authenticated
 * user short-circuits after layer 1.
 *
 * This exists because layers 2 and 3 used to be enforced ad hoc: hideFromPublic
 * in three server components and nowhere else, and the embargo in two of the
 * many routes that serve meeting content. Anything reachable by meeting UUID
 * bypassed both. Every anonymous-reachable route must call this rather than
 * re-deriving the rules.
 *
 * `surface` is what the anonymous caller is asking for. It defaults to
 * `"full"`, the strictest: under the PDF-only mode an anonymous visitor may
 * download the public agenda PDF (`"pdf"`) and nothing else about the meeting,
 * so only the agenda PDF route passes anything weaker. A new route that
 * forgets to say gets the Public Portal's answer, never a wider one.
 *
 * Fails closed on a mode error: getPublicArchiveMode() throws when it cannot
 * resolve a tenant, and an unanswerable privacy question is not a licence to
 * serve the agenda.
 *
 * Returns true when the meeting must be HIDDEN (respond 404).
 */
export async function meetingAccessDenied(
  // `id` is required: FREE's full portal is per meeting, so a row loaded
  // without its id could only get the archive-wide answer and would refuse
  // the released meeting's own pages.
  row: Pick<MeetingRow, "id" | "status" | "date" | "time">,
  user: QueryUser | null,
  surface: PublicSurface = "full",
): Promise<boolean> {
  // Only a REVIEW meeting can be decided by the audience setting, and the
  // authenticated path below does no database work at all — so the settings
  // read is bought only when it can change the answer.
  if (meetingHiddenFromViewer(row.status, user, await reviewAudienceFor(row.status))) return true;
  if (user) return false;

  let mode: PublicArchiveMode = "hidden";
  try {
    // The meeting's id decides FREE's per-meeting portal.
    mode = await getPublicArchiveMode(row.id);
  } catch (err) {
    console.error("[meeting-access] archive mode check failed, hiding:", err);
  }
  if (!anonymousMayReach(mode, surface)) return true;

  if (row.status === "PUBLISHED") {
    const { delayHours, timeZone } = await getPublicViewGate();
    if (!isPubliclyVisible(row, user, delayHours, timeZone)) return true;
  }
  return false;
}

function mapMeeting(m: MeetingRow, user: QueryUser | null): Meeting {
  const filteredSections = filterSectionsForUser(m.sections, user);
  const hideAi = hideAiForViewer(user, m.status);
  return {
    id: m.id,
    title: m.title,
    type: m.type,
    date: m.date,
    time: m.time,
    location: m.location,
    status: m.status,
    sections: filteredSections.map((s) => mapSection(s, m.status, user, hideAi)),
    aiSummaryVisibleToBoard: m.aiSummaryVisibleToBoard,
    podcastAudioDriveId: m.podcastAudioDriveId,
    podcastAudioVisibleToBoard: m.podcastAudioVisibleToBoard,
    phoneBriefingVisibleToBoard: m.phoneBriefingVisibleToBoard,
    motionsInNotes: m.motionsInNotes,
  };
}

async function queryMeetingMeta(db: TenantDatabase, id: string) {
  return db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: MEETING_COLUMNS,
  });
}

async function querySectionStubs(db: TenantDatabase, meetingId: string) {
  return db.query.sections.findMany({
    where: eq(sections.meetingId, meetingId),
    orderBy: [asc(sections.sortOrder)],
  });
}

async function querySectionWithItems(db: TenantDatabase, sectionId: string, meetingId: string) {
  return db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, meetingId)),
    with: {
      items: {
        orderBy: [asc(agendaItems.sortOrder)],
        with: {
          attachments: {
            orderBy: [asc(attachments.sortOrder)],
            // Not selected, same as meetingWithRelations: up to 500 kB per
            // paste that mapAgendaItem never emits.
            columns: { htmlContent: false as const },
          },
        },
      },
    },
  });
}

async function queryRemainingSectionsWithItems(db: TenantDatabase, meetingId: string, excludeSectionId: string) {
  return db.query.sections.findMany({
    where: and(eq(sections.meetingId, meetingId), not(eq(sections.id, excludeSectionId))),
    orderBy: [asc(sections.sortOrder)],
    with: {
      items: {
        orderBy: [asc(agendaItems.sortOrder)],
        with: {
          attachments: {
            orderBy: [asc(attachments.sortOrder)],
            // Not selected, same as meetingWithRelations: up to 500 kB per
            // paste that mapAgendaItem never emits.
            columns: { htmlContent: false as const },
          },
        },
      },
    },
  });
}

export interface MeetingViewerInitial {
  meeting: Meeting;
  initialLoadedSectionId: string | null;
}

/** Meeting header + section TOC stubs + the first visible section fully loaded. */
export async function getMeetingForViewerInitial(
  id: string,
  user: QueryUser | null = null,
): Promise<MeetingViewerInitial | null> {
  const db = await getTenantDb();
  // The stubs are read alongside the meeting rather than after it, and thrown
  // away unread if the access gate refuses. They are small rows; saving the
  // round trip matters on the most-visited page in the app.
  const [meta, stubRows] = await Promise.all([queryMeetingMeta(db, id), querySectionStubs(db, id)]);
  if (!meta) return null;
  if (await meetingAccessDenied(meta, user)) return null;

  const filteredStubs = filterSectionsForUser(
    stubRows.map((s) => ({ ...s, items: [] as SectionRow["items"] })),
    user,
  );
  const firstSectionId = filteredStubs[0]?.id ?? null;
  const hideAi = hideAiForViewer(user, meta.status);

  let firstFull: Section | null = null;
  if (firstSectionId) {
    const row = await querySectionWithItems(db, firstSectionId, meta.id);
    if (row) {
      const [filtered] = filterSectionsForUser([row], user);
      if (filtered) firstFull = mapSection(filtered, meta.status, user, hideAi);
    }
  }

  const sections = filteredStubs.map((s): Section => {
    if (s.id === firstSectionId && firstFull) return sanitizeSectionForViewer(firstFull);
    // Map the FILTERED stub, not the raw row. Looking the row back up out of
    // `stubRows` here discarded filterSectionsForUser's redaction and put every
    // section's description and motion — including private sections' — back
    // into the payload sent to the browser.
    return sanitizeSectionForViewer(mapSectionStub(s as SectionStubRow));
  });

  return {
    meeting: {
      id: meta.id,
      title: meta.title,
      type: meta.type,
      date: meta.date,
      time: meta.time,
      location: meta.location,
      status: meta.status,
      sections,
    },
    initialLoadedSectionId: firstSectionId,
  };
}

/** Remaining sections (full items + attachments) for background hydration. */
export async function getMeetingViewerRemainingSections(
  id: string,
  excludeSectionId: string,
  user: QueryUser | null = null,
): Promise<Section[] | null> {
  const db = await getTenantDb();
  const meta = await queryMeetingMeta(db, id);
  if (!meta) return null;
  if (await meetingAccessDenied(meta, user)) return null;

  const rows = await queryRemainingSectionsWithItems(db, meta.id, excludeSectionId);
  const hideAi = hideAiForViewer(user, meta.status);
  return filterSectionsForUser(rows, user).map((s) =>
    sanitizeSectionForViewer(mapSection(s, meta.status, user, hideAi)),
  );
}

/**
 * The statuses an AUTHENTICATED caller may see in a meeting list.
 *
 * The meeting-list visibility rule, in a form a WHERE clause can hold. Two things make that safe, and
 * both are why this is restricted to authenticated callers:
 *
 *   - the publish-delay embargo short-circuits on `if (user) return true`
 *     (`isPubliclyVisible`), so it cannot hide a PUBLISHED meeting from anyone
 *     signed in; and
 *   - the district-wide hideFromPublic switch likewise only binds anonymous
 *     visitors.
 *
 * So for a signed-in user, list visibility is a function of role and status
 * alone. ARCHIVED rides with DRAFT.
 */
export async function visibleStatusesForList(user: QueryUser): Promise<MeetingStatus[]> {
  const statuses: MeetingStatus[] = ["PUBLISHED"];
  // READER is authenticated but content-equivalent to PUBLIC.
  if (user.role === "READER") return statuses;
  if (await canSeeReviewMeetings(user)) statuses.push("REVIEW");
  if (canViewDraftMeeting(user)) statuses.push("DRAFT", "ARCHIVED");
  return statuses;
}

/**
 * The meetings a command could plausibly mean, fetched as such.
 *
 * The command panel needs about two dozen meetings near today — titles, dates
 * and section titles — to turn "add an item to the October meeting" into an id.
 * It used to load the district's
 * ENTIRE agenda history with every section, item and attachment, and then
 * throwing all but the titles away. Nothing downstream reads an item or an
 * attachment. That cost grew with every meeting a district ever held, on every
 * command anyone typed, while the work stayed the same size.
 *
 * The window is a count rather than a date range, matching
 * `selectCandidateMeetings`: the nearest upcoming meetings, plus a few recent
 * past ones for "the item I forgot to add to last month's agenda". Expressing
 * it as a date range instead would quietly change the result for districts that
 * meet rarely or often.
 *
 * ORDER MATTERS: the status filter runs BEFORE the limit. Limiting first and
 * filtering after would hand a role that cannot see drafts fewer candidates
 * than it gets today — a run of hidden meetings would eat the allowance — and
 * the only symptom would be the panel failing to resolve a meeting it used to
 * find.
 *
 * Returns ascending by date, so `selectCandidateMeetings` still decides the final shape and ordering.
 */
export async function getCommandCandidateMeetings(
  user: QueryUser,
  today: string,
): Promise<Array<{ id: string; title: string; date: string; status: MeetingStatus; sections: Array<{ id: string; title: string; isPrivate: boolean }> }>> {
  const statuses = await visibleStatusesForList(user);
  const db = await getTenantDb();

  // Only what the prompt reads. No items, no attachments.
  const columns = { id: true, title: true, date: true, status: true } as const;
  const withSections = {
    sections: {
      orderBy: [asc(sections.sortOrder)],
      columns: { id: true, title: true, isPrivate: true } as const,
    },
  };

  const [upcoming, recentPast] = await Promise.all([
    db.query.meetings.findMany({
      where: and(inArray(meetings.status, statuses), gte(meetings.date, today)),
      orderBy: [asc(meetings.date)],
      limit: CANDIDATE_MAX_UPCOMING,
      columns,
      with: withSections,
    }),
    db.query.meetings.findMany({
      where: and(inArray(meetings.status, statuses), lt(meetings.date, today)),
      // Nearest-first so the limit keeps the meetings closest to today, then
      // flipped below so the whole list reads ascending.
      orderBy: [desc(meetings.date)],
      limit: CANDIDATE_MAX_PAST,
      columns,
      with: withSections,
    }),
  ]);

  return [...recentPast.reverse(), ...upcoming];
}

/** Get a single meeting by ID with full nested data, filtered by user permissions */
/**
 * The agenda builder's slice of a meeting.
 *
 * The builder renders section headers, item titles, two attachment count pills
 * (filenames only as a `title=` tooltip) and a 70-character plain-text preview
 * of the section text. It never renders an item's body — editing one navigates
 * to the item page, which loads it fresh.
 *
 * So the full graph was the wrong payload for it: every item's description and
 * aiSummary HTML, plus every attachment's storage key, mime type, size, URL,
 * pasted htmlContent and its own aiSummary, transferred and parsed for a UI
 * that shows none of it. Dropping the item bodies also drops the two
 * `sanitize-html` passes per item that `sanitizeSectionForEditor` runs across
 * the whole agenda — server CPU that scaled with the agenda's total HTML.
 *
 * Section `description`/`motion` stay, and stay sanitized: the preview reads
 * them, and SectionTextEditModal loads them straight into TipTap.
 *
 * These are structural types rather than the shared `Meeting`, so the compiler
 * is what proves nothing in the builder reads a dropped field.
 */
// mimeType rides along for the publish dialog's file preview, which must
// tell a PDF from a link or a pasted page without a second request.
export type BuilderAttachment = Pick<
  Attachment,
  "id" | "fileName" | "mimeType" | "isPrivate" | "sortOrder"
>;
export type BuilderItem = Pick<
  AgendaItem,
  "id" | "sectionId" | "title" | "sortOrder" | "status" | "isPrivate" | "createdBy"
> & { attachments: BuilderAttachment[] };
export type BuilderSection = Omit<Section, "items"> & { items: BuilderItem[] };
export type BuilderMeeting = Omit<Meeting, "sections"> & { sections: BuilderSection[] };

function projectSectionForBuilder(section: Section): BuilderSection {
  return {
    ...section,
    // Kept and sanitized — the preview reads these and the edit modal puts
    // them into TipTap.
    description: sanitizeRichTextForStorage(section.description),
    motion: sanitizeRichTextForStorage(section.motion),
    items: section.items.map((i) => ({
      id: i.id,
      sectionId: i.sectionId,
      title: i.title,
      sortOrder: i.sortOrder,
      status: i.status,
      isPrivate: i.isPrivate,
      createdBy: i.createdBy,
      attachments: i.attachments.map((a) => ({
        id: a.id,
        fileName: a.fileName,
        mimeType: a.mimeType,
        isPrivate: a.isPrivate,
        sortOrder: a.sortOrder,
      })),
    })),
  };
}

/**
 * Same lookup, access gate and privacy filtering as `getMeetingById` — only
 * the final projection differs. Sharing `mapMeeting` is the point: the rules
 * that decide what a given user may see must not be reimplemented per caller.
 */
export async function getMeetingForBuilder(
  id: string,
  user: QueryUser | null = null
): Promise<BuilderMeeting | null> {
  const row = await queryMeetingById(await getTenantDb(), id);
  if (!row) return null;
  if (await meetingAccessDenied(row, user ?? null)) return null;
  const meeting = mapMeeting(row, user ?? null);
  return { ...meeting, sections: meeting.sections.map(projectSectionForBuilder) };
}

/**
 * The Draft Minutes editor's slice of a meeting.
 *
 * The page needs section/item titles (Agenda drawer + card deck), descriptions
 * and section motions (seed empty notes / motion fields), and each item's
 * recommended action (motion fallback + ROLL_CALL / STATEMENT gating). It
 * never renders attachments, Private notes (`aiSummary`), or board summaries
 * (`itemSummary`) — those were the bulk of the old full-graph payload, and
 * sanitizing every item's description AND aiSummary was the CPU spike that
 * scaled with agenda size (same footgun `getMeetingForBuilder` documents).
 */
export type MinutesItem = Pick<
  AgendaItem,
  | "id"
  | "sectionId"
  | "title"
  | "description"
  | "recommendedAction"
  | "recommendedActionType"
  | "hasAgendaMotion"
  | "sortOrder"
  | "status"
  | "isPrivate"
  | "createdBy"
>;
export type MinutesSection = Pick<
  Section,
  | "id"
  | "meetingId"
  | "title"
  | "description"
  | "motion"
  | "motionIsReady"
  | "descriptionIsPrivate"
  | "descriptionIsReady"
  | "sortOrder"
  | "isPrivate"
  | "motionSortOrder"
  | "hasAgendaMotion"
> & { items: MinutesItem[] };
export type MinutesMeeting = Omit<Meeting, "sections"> & { sections: MinutesSection[] };

function projectSectionForMinutes(section: Section): MinutesSection {
  return {
    id: section.id,
    meetingId: section.meetingId,
    title: section.title,
    description: sanitizeRichTextForStorage(section.description),
    motion: sanitizeRichTextForStorage(section.motion),
    motionIsReady: section.motionIsReady,
    descriptionIsPrivate: section.descriptionIsPrivate,
    descriptionIsReady: section.descriptionIsReady,
    sortOrder: section.sortOrder,
    isPrivate: section.isPrivate,
    motionSortOrder: section.motionSortOrder,
    items: section.items.map((i) => ({
      id: i.id,
      sectionId: i.sectionId,
      title: i.title,
      description: sanitizeRichTextForStorage(i.description) ?? "",
      recommendedAction: i.recommendedAction,
      recommendedActionType: i.recommendedActionType,
      sortOrder: i.sortOrder,
      status: i.status,
      isPrivate: i.isPrivate,
      createdBy: i.createdBy,
    })),
  };
}

/**
 * Same lookup, access gate and privacy filtering as `getMeetingById` — only
 * the final projection differs.
 */
export async function getMeetingForMinutes(
  id: string,
  user: QueryUser | null = null
): Promise<MinutesMeeting | null> {
  const row = await queryMeetingById(await getTenantDb(), id);
  if (!row) return null;
  if (await meetingAccessDenied(row, user ?? null)) return null;
  const meeting = mapMeeting(row, user ?? null);
  return { ...meeting, sections: meeting.sections.map(projectSectionForMinutes) };
}

/**
 * The item editor's slice: one item in full, every other item as a title.
 *
 * The editor edits a single item, and uses the rest of the agenda only for
 * three lists of titles — previous/next, the section dropdown, and the
 * quick-nav drawer. Reading the whole graph for that meant every OTHER item's
 * description, aiSummary, recommendedAction and attachment rows were loaded,
 * sanitized and serialized to render a page that shows their titles.
 *
 * The sanitizer is the sharp edge: `sanitizeSectionForEditor` runs
 * `sanitize-html` over an item's description AND aiSummary, so a 60-item
 * agenda paid 120 parse-and-serialize passes to open one item. Here it runs
 * twice, on the item actually being edited.
 *
 * Returns the target item separately rather than leaving the caller to find it
 * in the tree, because after this projection it is the only place a full item
 * exists. `null` for the item means the same thing it always did — no such id,
 * or `mapMeeting`'s privacy filtering removed it for this user — and the
 * caller still answers 404.
 */
export type ItemEditorItemStub = Pick<AgendaItem, "id" | "title" | "sortOrder">;
export type ItemEditorSection = Omit<Section, "items"> & { items: ItemEditorItemStub[] };
export type ItemEditorMeeting = Omit<Meeting, "sections"> & { sections: ItemEditorSection[] };

export async function getMeetingForItemEditor(
  id: string,
  itemId: string,
  user: QueryUser | null = null
): Promise<{
  meeting: ItemEditorMeeting;
  item: AgendaItem | null;
  sectionId: string;
  sectionIsPrivate: boolean;
} | null> {
  const row = await queryMeetingById(await getTenantDb(), id);
  if (!row) return null;
  if (await meetingAccessDenied(row, user ?? null)) return null;
  // Same mapping, so the same access gate and the same privacy filtering — the
  // rules deciding what this user may see are not reimplemented here.
  const meeting = mapMeeting(row, user ?? null);

  let item: AgendaItem | null = null;
  let sectionId = "";
  let sectionIsPrivate = false;

  const sections: ItemEditorSection[] = meeting.sections.map((section) => {
    const found = section.items.find((i) => i.id === itemId);
    if (found) {
      sectionId = section.id;
      sectionIsPrivate = section.isPrivate;
      // The one item that is rendered as rich text, so the one that is
      // sanitized. sanitizeSectionForEditor does a whole section; this does
      // the two fields that reach the editor.
      item = {
        ...found,
        description: sanitizeRichTextForStorage(found.description) ?? "",
        aiSummary: sanitizeRichTextForStorage(found.aiSummary),
      };
    }
    return {
      ...section,
      // Section text is edited elsewhere and never rendered by this page, so
      // it is dropped rather than sanitized.
      description: null,
      motion: null,
      items: section.items.map((i) => ({
        id: i.id,
        title: i.title,
        sortOrder: i.sortOrder,
      })),
    };
  });

  return { meeting: { ...meeting, sections }, item, sectionId, sectionIsPrivate };
}

export async function getMeetingById(id: string, user: QueryUser | null = null): Promise<Meeting | null> {
  const row = await queryMeetingById(await getTenantDb(), id);
  if (!row) return null;
  // Status/role gate, the district privacy switch, and the publish-delay
  // embargo — the inline copies of the first and third used to live here and
  // omitted the second entirely.
  if (await meetingAccessDenied(row, user ?? null)) return null;
  const meeting = mapMeeting(row, user ?? null);
  return { ...meeting, sections: meeting.sections.map(sanitizeSectionForEditor) };
}

// --- Dashboard queries ---

export interface DashboardMeeting {
  id: string;
  title: string;
  type: MeetingType;
  date: string;
  time: string;
  location: string;
  status: "DRAFT" | "REVIEW" | "PUBLISHED" | "ARCHIVED";
  /**
   * Whether a podcast render exists. The ONLY derived field here, because it
   * is the only one the dashboard renders (it gates the Podcast affordance via
   * canViewPodcast). It is a plain NOT NULL test on the meetings row, not a
   * join.
   *
   * This interface used to also carry hasSummary, hasPacket, hasPodcast,
   * attachmentCount, privateAttachmentCount and itemCounts. Nothing read them.
   * Between them they cost five correlated subqueries PER ROW — an EXISTS
   * against meeting_summaries, two COUNT(*)s joining attachments through
   * agenda_items and sections, and two more counting agenda_items by status —
   * so a twenty-meeting dashboard re-executed a hundred subqueries to produce
   * numbers that were serialized into the payload and dropped.
   */
  hasPodcastAudio: boolean;
  /** Per-meeting toggle: whether the AI item-summary PDF is available to
   *  board-level (non-admin) roles. */
  aiSummaryVisibleToBoard: boolean;
  /** Per-meeting toggle: whether the podcast audio is available to
   *  board-level (non-admin) roles. */
  podcastAudioVisibleToBoard: boolean;
  phoneBriefingVisibleToBoard: boolean;
}

/**
 * Get active meetings for the dashboard (drafts + upcoming published).
 *
 * One statement, and deliberately a flat one: explicit column selection plus a
 * single NOT NULL test, with no correlated subqueries and nothing joined.
 *
 * It used to carry five per-row correlated subqueries — a summary EXISTS, two
 * attachment COUNT(*)s joining through agenda_items and sections, and two
 * agenda_items counts by status — none of which the dashboard rendered. They
 * also needed the privacy and STAFF-ownership filters that existed solely to
 * scope them, so all of it went together. If a count comes back, add it to
 * DashboardMeeting and check the client actually reads it: the previous ones
 * were computed, serialized and dropped.
 *
 * Timezone: Uses America/Chicago (Central Time) for date comparisons because school board
 * meetings operate on local time. Without this, UTC-based date math could make meetings
 * disappear from the dashboard before they actually occur in the board's timezone.
 *
 * Board access: board roles see no drafts here, because they see no drafts
 * anywhere — see `canViewDraftMeeting`. Their early look at an agenda is the
 * REVIEW step, and who gets it is the district's `reviewPreviewAudience`.
 */
export async function getDashboardMeetings(user: QueryUser | null = null): Promise<DashboardMeeting[]> {
  const db = await getTenantDb();
  const canSeeDrafts = canViewDraftMeeting(user ?? null);
  const canSeeReview = await canSeeReviewMeetings(user ?? null);

  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  // Two independent axes, not one role ladder: DRAFT belongs to the people who
  // write the agenda, REVIEW to whoever the district shares it with. A user can
  // have either, both, or neither.
  const unpublishedCondition = canSeeDrafts
    ? or(eq(meetings.status, "DRAFT"), eq(meetings.status, "REVIEW"))
    : canSeeReview
      ? eq(meetings.status, "REVIEW")
      : undefined;

  const upcomingPublished = and(
    eq(meetings.status, "PUBLISHED"),
    gte(meetings.date, today)
  );

  const conditions = unpublishedCondition
    ? or(unpublishedCondition, upcomingPublished)
    : upcomingPublished;

  const hasPodcastAudioSubquery = sql<boolean>`(
    ${sql.raw(`"meetings"."podcast_audio_drive_id"`)} IS NOT NULL
  )`;

  const rows = await db
    .select({
      id: meetings.id,
      title: meetings.title,
      type: meetings.type,
      date: meetings.date,
      time: meetings.time,
      location: meetings.location,
      status: meetings.status,
      hasPodcastAudio: hasPodcastAudioSubquery,
      aiSummaryVisibleToBoard: meetings.aiSummaryVisibleToBoard,
      podcastAudioVisibleToBoard: meetings.podcastAudioVisibleToBoard,
      phoneBriefingVisibleToBoard: meetings.phoneBriefingVisibleToBoard,
    })
    .from(meetings)
    .where(conditions)
    .orderBy(...meetingChronologicalOrder("asc"));

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    type: r.type,
    date: r.date,
    time: r.time,
    location: r.location,
    status: r.status,
    hasPodcastAudio: !!r.hasPodcastAudio,
    aiSummaryVisibleToBoard: !!r.aiSummaryVisibleToBoard,
    podcastAudioVisibleToBoard: !!r.podcastAudioVisibleToBoard,
    phoneBriefingVisibleToBoard: r.phoneBriefingVisibleToBoard !== false,
  }));
}

// --- Archive queries ---

export interface ArchiveFilters {
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  schoolYear?: string;
  limit?: number;
}

export interface ArchiveMeeting {
  id: string;
  title: string;
  date: string;
  time: string;
  location: string;
  status: "DRAFT" | "REVIEW" | "PUBLISHED" | "ARCHIVED";
  hasMinutes: boolean;
  /** An approved minutes file (minutes_files) has been uploaded and is visible
   *  to this user — gates the "Approved Minutes" download. Distinct from
   *  hasMinutes, which reflects narrative minutes text in the `minutes` table. */
  hasMinutesFile: boolean;
  hasPublicSummary: boolean;
  hasBoardSummary: boolean;
  hasPacket: boolean;
  /** Per-meeting toggle: whether the AI item-summary PDF is available to
   *  board-level (non-admin) roles. Distinct from hasBoardSummary above,
   *  which reflects the separate narrative meeting_summaries feature. */
  aiSummaryVisibleToBoard: boolean;
  /** Podcast audio exists, and whether it is shared with board-level roles —
   *  the same pair the dashboard tile reads for its Podcast button. */
  hasPodcastAudio: boolean;
  podcastAudioVisibleToBoard: boolean;
  phoneBriefingVisibleToBoard: boolean;
}

/**
 * An archive result as an anonymous visitor sees it under the PDF-only mode:
 * the tile (title, date, time, location, status) and nothing that points past
 * the agenda PDF — no keyword-matched items, minutes, summaries, packet or
 * podcast. The tile renders only what these flags admit, so clearing them is
 * what keeps a Portal-only download from appearing on it.
 */
export function pdfOnlyArchiveResult(m: ArchiveSearchResult): ArchiveSearchResult {
  return {
    id: m.id,
    title: m.title,
    date: m.date,
    time: m.time,
    location: m.location,
    status: m.status,
    hasMinutes: false,
    hasMinutesFile: false,
    hasPublicSummary: false,
    hasBoardSummary: false,
    hasPacket: false,
    aiSummaryVisibleToBoard: false,
    hasPodcastAudio: false,
    podcastAudioVisibleToBoard: false,
    phoneBriefingVisibleToBoard: false,
  };
}

/** Rich-text HTML → one line of plain text for a search-result snippet. */
function searchSnippetText(html: string | null): string {
  return stripHtml(html ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

export interface ArchiveSearchResult extends ArchiveMeeting {
  matchingItems?: { id: string; title: string; description: string; sectionTitle: string }[];
}

/** Get archived (published) meetings with server-side filtering */
export async function getArchivedMeetings(
  filters: ArchiveFilters,
  user: QueryUser | null = null
): Promise<{ meetings: ArchiveSearchResult[]; totalCount: number }> {
  const db = await getTenantDb();
  const { search, dateFrom, dateTo, schoolYear, limit } = filters;
  const canSeePrivate = canViewPrivateSection(user ?? null);

  // Build WHERE conditions
  const conditions = [eq(meetings.status, "PUBLISHED")];

  // Enforce 5-year lookback limit
  const fiveYearsAgo = new Date();
  fiveYearsAgo.setFullYear(fiveYearsAgo.getFullYear() - 5);
  const fiveYearCutoff = fiveYearsAgo.toISOString().slice(0, 10);
  conditions.push(gte(meetings.date, fiveYearCutoff));

  // School year filter: July of startYear through June of endYear
  if (schoolYear) {
    const [startYearStr] = schoolYear.split("-");
    const startYear = parseInt(startYearStr, 10);
    conditions.push(gte(meetings.date, `${startYear}-07-01`));
    conditions.push(lte(meetings.date, `${startYear + 1}-06-30`));
  } else if (search && !dateFrom && !dateTo) {
    // Text search without school year or date range: scope to past 24 months
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - 24);
    const cutoffStr = cutoff.toISOString().slice(0, 10);
    conditions.push(gte(meetings.date, cutoffStr));
  }

  // Explicit date range filters
  if (dateFrom) conditions.push(gte(meetings.date, dateFrom));
  if (dateTo) conditions.push(lte(meetings.date, dateTo));

  // Text search via ILIKE across meeting title, section titles, item titles/descriptions
  if (search) {
    const pattern = `%${search}%`;
    // Section titles are public even for a private section — the archive and
    // the public agenda PDF both render them, withholding only the section's
    // items and body text. So this subquery needs no privacy filter.
    const s = db
      .select({ one: sql`1` })
      .from(sections)
      .where(
        and(
          eq(sections.meetingId, meetings.id),
          sql`${sections.title} ILIKE ${pattern}`
        )
      );
    // Item text is NOT public. This subquery used to run unfiltered while the
    // matchingItems query below applied a privacy filter, so a term appearing
    // only in a private item returned the meeting card with an empty match
    // list — a yes/no oracle over private content, one keyword at a time (and
    // an inflated totalCount). Apply the same filter matchingItems uses, so a
    // meeting matches on item text only when that text is one the caller would
    // actually be shown.
    const itemPrivacyFilter = canSeePrivate
      ? undefined
      : and(eq(sections.isPrivate, false), eq(agendaItems.isPrivate, false));
    const i = db
      .select({ one: sql`1` })
      .from(agendaItems)
      .innerJoin(sections, eq(agendaItems.sectionId, sections.id))
      .where(
        and(
          eq(sections.meetingId, meetings.id),
          itemPrivacyFilter,
          or(
            sql`${agendaItems.title} ILIKE ${pattern}`,
            sql`${agendaItems.description} ILIKE ${pattern}`
          )
        )
      );
    conditions.push(
      or(
        sql`${meetings.title} ILIKE ${pattern}`,
        exists(s),
        exists(i)
      )!
    );
  }

  const where = and(...conditions);

  // Count total matches. Kicked off here but awaited alongside the page query
  // and the publish-delay setting below — the three are independent, and run
  // in series they were three Neon round trips stacked in front of the archive
  // (the landing page for most visitors).
  const countPromise = db
    .select({ count: sql<number>`count(*)` })
    .from(meetings)
    .where(where);

  // Same reasoning: this reads a tenant setting, not the meetings it filters,
  // so it does not need the rows to start.
  const publicGatePromise = getPublicViewGate();

  // Determine result limit: school year => no limit, otherwise use provided or default 10
  const effectiveLimit = schoolYear ? undefined : (limit ?? 10);

  // Fetch meeting-level fields + item count (respecting private section visibility)
  // Use sql.raw for the outer table column reference in the correlated subquery
  const meetingsId = sql.raw(`"meetings"."id"`);

  const hasMinutesSubquery = sql<boolean>`EXISTS (
    SELECT 1 FROM minutes m
    WHERE m.meeting_id = ${meetingsId}
      AND m.content != ''
  )`;

  // Approved minutes file upload. Non-admins only count non-private files,
  // matching what the download endpoint will actually serve them.
  const minutesFilePrivacyFilter = canSeePrivate ? sql`` : sql`AND mf.is_private = false`;
  const hasMinutesFileSubquery = sql<boolean>`EXISTS (
    SELECT 1 FROM minutes_files mf
    WHERE mf.meeting_id = ${meetingsId}
      ${minutesFilePrivacyFilter}
  )`;

  const hasPublicSummarySubquery = sql<boolean>`EXISTS (
    SELECT 1 FROM meeting_summaries ms
    WHERE ms.meeting_id = ${meetingsId}
      AND ms.version = 'PUBLIC'
  )`;

  const hasBoardSummarySubquery = sql<boolean>`EXISTS (
    SELECT 1 FROM meeting_summaries ms
    WHERE ms.meeting_id = ${meetingsId}
      AND ms.version = 'BOARD'
  )`;

  let query = db
    .select({
      id: meetings.id,
      title: meetings.title,
      date: meetings.date,
      time: meetings.time,
      location: meetings.location,
      status: meetings.status,
      hasMinutes: hasMinutesSubquery,
      hasMinutesFile: hasMinutesFileSubquery,
      hasPublicSummary: hasPublicSummarySubquery,
      hasBoardSummary: hasBoardSummarySubquery,
      aiSummaryVisibleToBoard: meetings.aiSummaryVisibleToBoard,
      hasPodcastAudio: sql<boolean>`(${meetings.podcastAudioDriveId} IS NOT NULL)`,
      podcastAudioVisibleToBoard: meetings.podcastAudioVisibleToBoard,
      phoneBriefingVisibleToBoard: meetings.phoneBriefingVisibleToBoard,
    })
    .from(meetings)
    .where(where)
    .orderBy(...meetingChronologicalOrder("desc"))
    .$dynamic();

  if (effectiveLimit) {
    query = query.limit(effectiveLimit);
  }

  const [rows, countResult, publicGate] = await Promise.all([
    query,
    countPromise,
    publicGatePromise,
  ]);
  const totalCount = Number(countResult[0].count);

  // Published meetings may still be embargoed from the public until N hours
  // before the meeting — filter those out for unauthenticated visitors.
  const visibleRows = rows.filter((r) =>
    r.status !== "PUBLISHED" ||
    isPubliclyVisible(r, user ?? null, publicGate.delayHours, publicGate.timeZone)
  );

  // For search results, fetch matching items within the returned meetings
  let results: ArchiveSearchResult[] = visibleRows.map((r) => ({
    id: r.id,
    title: r.title,
    date: r.date,
    time: r.time,
    location: r.location,
    status: r.status,
    hasMinutes: Boolean(r.hasMinutes),
    hasMinutesFile: Boolean(r.hasMinutesFile),
    hasPublicSummary: Boolean(r.hasPublicSummary),
    hasBoardSummary: Boolean(r.hasBoardSummary),
    aiSummaryVisibleToBoard: Boolean(r.aiSummaryVisibleToBoard),
    hasPodcastAudio: Boolean(r.hasPodcastAudio),
    podcastAudioVisibleToBoard: Boolean(r.podcastAudioVisibleToBoard),
    phoneBriefingVisibleToBoard: r.phoneBriefingVisibleToBoard !== false,
    hasPacket: r.status === "PUBLISHED",
  }));

  if (search && results.length > 0) {
    const meetingIds = results.map((r) => r.id);
    const pattern = `%${search}%`;

    // Hide both private sections and individually-private items when the user
    // can't view private content.
    const privateFilter = canSeePrivate
      ? sql`true`
      : sql`s.is_private = false AND ai.is_private = false`;

    const matchingItemRows = await db.execute(sql`
      SELECT
        ai.id,
        ai.title,
        ai.description,
        s.title AS section_title,
        s.meeting_id
      FROM agenda_items ai
      INNER JOIN sections s ON ai.section_id = s.id
      WHERE s.meeting_id = ANY(${sql`ARRAY[${sql.join(meetingIds.map(id => sql`${id}::uuid`), sql`, `)}]`})
        AND ${privateFilter}
        AND (
          ai.title ILIKE ${pattern}
          OR ai.description ILIKE ${pattern}
        )
      ORDER BY s.sort_order, ai.sort_order
    `);

    // Group matching items by meeting_id
    const itemsByMeeting = new Map<string, ArchiveSearchResult["matchingItems"]>();
    for (const row of matchingItemRows.rows) {
      const r = row as { id: string; title: string; description: string; section_title: string; meeting_id: string };
      if (!itemsByMeeting.has(r.meeting_id)) {
        itemsByMeeting.set(r.meeting_id, []);
      }
      itemsByMeeting.get(r.meeting_id)!.push({
        id: r.id,
        title: r.title,
        // Stored as editor HTML; the archive shows a two-line plain snippet,
        // which printed the raw `<p>…</p>` markup.
        description: searchSnippetText(r.description),
        sectionTitle: r.section_title,
      });
    }

    results = results.map((m) => ({
      ...m,
      matchingItems: itemsByMeeting.get(m.id),
    }));
  }

  // Page-scoped correction only (doesn't account for embargoed meetings
  // outside the fetched page) — acceptable since totalCount isn't rendered.
  const delayFilteredCount = rows.length - visibleRows.length;

  return { meetings: results, totalCount: totalCount - delayFilteredCount };
}

/** Get distinct school years from published meeting dates */
export async function getAvailableSchoolYears(): Promise<string[]> {
  const db = await getTenantDb();
  const fiveYearsAgo = new Date();
  fiveYearsAgo.setFullYear(fiveYearsAgo.getFullYear() - 5);
  const fiveYearCutoff = fiveYearsAgo.toISOString().slice(0, 10);

  const rows = await db
    .select({ date: meetings.date })
    .from(meetings)
    .where(and(eq(meetings.status, "PUBLISHED"), gte(meetings.date, fiveYearCutoff)));

  const years = new Set<string>();
  for (const row of rows) {
    const d = new Date(row.date + "T00:00:00");
    const month = d.getMonth();
    const year = d.getFullYear();
    const startYear = month < 6 ? year - 1 : year;
    years.add(`${startYear}-${startYear + 1}`);
  }

  return [...years].sort((a, b) => b.localeCompare(a));
}

/**
 * How much of this district's archive anonymous visitors see: `hidden`,
 * `pdf` (tiles and agenda PDFs only) or `full` (the Public Portal). See
 * src/lib/public-archive.ts for the modes.
 *
 * The district's stored choice (`publicArchiveMode`, falling back to the old
 * `hideFromPublic` switch when never saved), capped by its plan: `full` needs
 * the Public Portal add-on, so a Core district that stored `full` gets `pdf`.
 * The cap is applied on every read rather than written back, so a stored
 * choice can never outlive a downgrade and returns intact on an upgrade.
 *
 * Hidden by default on every plan: a district opts IN to publishing.
 *
 * Refuses to answer without a tenant. A plan-based shortcut here once returned
 * "public" for a request with no tenant context, which is indistinguishable
 * from a real district on that plan. Every other gate in the codebase fails
 * closed; a privacy gate must not be the one that fails open.
 */
export async function getPublicArchiveMode(meetingId?: string): Promise<PublicArchiveMode> {
  const { id: tenantId, plan } = await getTenantContext();
  if (!tenantId) {
    throw new Error(
      "getPublicArchiveMode() has no tenant context — refusing to answer a " +
        "privacy question for an unknown tenant. Ensure the request is routed " +
        "through /{slug}/... so x-tenant-id is set."
    );
  }
  const mode = await chosenArchiveMode(tenantId, plan);

  // FREE's portal is per meeting: the full portal covers the district's one
  // released meeting, and every other meeting it has published shows as a
  // tile with its PDF. Without this, a paid district that cancelled would keep
  // the full portal on its whole archive for nothing. An archive-wide question
  // (no meeting named) gets "pdf". Fails to "pdf", never "full".
  if (plan === "FREE" && mode === "full") {
    if (!meetingId) return "pdf";
    try {
      return (await getFreeReleasedMeetingId(await getTenantDb(tenantId))) === meetingId
        ? "full"
        : "pdf";
    } catch (err) {
      console.error("[public-archive] released-meeting read failed, capping at pdf:", err);
      return "pdf";
    }
  }
  return mode;
}

/**
 * The mode a FREE district's released meeting gets — its chosen mode capped
 * by plan, without the per-meeting cut. For the editor's notices about the
 * meeting being released (it has no slot yet when Publish is first pressed).
 * Every public route uses `getPublicArchiveMode(meetingId)` instead.
 */
export async function getReleasedMeetingArchiveMode(): Promise<PublicArchiveMode> {
  const { id: tenantId, plan } = await getTenantContext();
  if (!tenantId) return "hidden";
  return chosenArchiveMode(tenantId, plan);
}

/**
 * The one meeting that keeps its full portal tile in an otherwise PDF-only
 * archive: a FREE district's released meeting, when the district chose the
 * full portal. Null for every other plan or choice. Fails to null.
 */
export async function getArchivePortalMeetingId(): Promise<string | null> {
  const { id: tenantId, plan } = await getTenantContext();
  if (!tenantId || plan !== "FREE") return null;
  try {
    if ((await chosenArchiveMode(tenantId, plan)) !== "full") return null;
    return await getFreeReleasedMeetingId(await getTenantDb(tenantId));
  } catch (err) {
    console.error("[public-archive] portal meeting read failed, none:", err);
    return null;
  }
}

/**
 * The district's stored choice (falling back to the old switch), capped by
 * plan. Through the settings cache, batched with publicViewDelayHours: every
 * path that reads this goes on to read the delay in the same request. None of
 * the keys has an env fallback, so the resolved values are the raw rows.
 */
async function chosenArchiveMode(tenantId: string, plan: string | null | undefined): Promise<PublicArchiveMode> {
  const values = await getTenantSettings(
    [PUBLIC_ARCHIVE_MODE_KEY, "hideFromPublic", "publicViewDelayHours"],
    tenantId
  );
  return effectiveArchiveMode(
    storedArchiveMode(values[PUBLIC_ARCHIVE_MODE_KEY], values.hideFromPublic, plan),
    plan,
  );
}

/**
 * Who this district lets see a meeting while it is in REVIEW — the board
 * president alone (the default), or every board member.
 *
 * Deliberately does NOT throw on a missing tenant context, unlike the two
 * public-visibility resolvers above. Their safe answer depends on a stored
 * value, so an unanswerable question has to be refused; this one's safe answer
 * is a constant — PRESIDENT is the narrower audience — so falling back to it
 * hides more rather than less. An unparseable stored value lands in the same
 * place (see `parseReviewPreviewAudience`).
 */
export async function getReviewPreviewAudience(): Promise<ReviewPreviewAudience> {
  const tenantId = await getTenantId().catch(() => null);
  if (!tenantId) return DEFAULT_REVIEW_PREVIEW_AUDIENCE;
  try {
    return parseReviewPreviewAudience(
      await getTenantSetting(REVIEW_PREVIEW_SETTING_KEY, tenantId)
    );
  } catch (err) {
    console.error("[review-preview] audience read failed, narrowing to president:", err);
    return DEFAULT_REVIEW_PREVIEW_AUDIENCE;
  }
}

/**
 * The audience, but only paid for when it can matter.
 *
 * Every other status answers the same way under both settings, and the callers
 * of this sit on paths that otherwise touch no settings at all (an
 * authenticated `meetingAccessDenied` does no database work whatsoever). The
 * value returned for a non-REVIEW status is never read.
 */
async function reviewAudienceFor(status: MeetingStatus): Promise<ReviewPreviewAudience> {
  return status === "REVIEW"
    ? getReviewPreviewAudience()
    : DEFAULT_REVIEW_PREVIEW_AUDIENCE;
}

/**
 * May this user see a REVIEW meeting? `canViewReviewMeeting` with the district
 * setting resolved, for the callers that need one boolean hoisted out of a
 * sync filter or a query builder.
 *
 * Only a board role's answer depends on the stored value — the agenda writers
 * see REVIEW either way, and everyone else sees it under neither — so the
 * settings read is skipped for the rest. The placeholder handed to those is
 * discarded by `canViewReviewMeeting`, which stays the one place the rule is
 * written down.
 */
export async function canSeeReviewMeetings(user: QueryUser | null): Promise<boolean> {
  const role = user?.role;
  const audience =
    role === "BOARD_PRESIDENT" || role === "BOARD_MEMBER"
      ? await getReviewPreviewAudience()
      : DEFAULT_REVIEW_PREVIEW_AUDIENCE;
  return canViewReviewMeeting(user, audience);
}

/** Hours before a meeting's scheduled date/time that it becomes visible to
 *  unauthenticated visitors. "0" = immediate (default).
 *
 *  Available on every plan. It used to be Pro-gated, which had no reading
 *  under the current model: holding a published agenda back for a day is
 *  scheduling, not a model call, and Pro now buys AI and nothing else.
 *
 *  Tenant still resolved first, and required: a missing context read as
 *  "DEFAULT" and returned 0, silently bypassing a district's publish delay. */
export async function getPublicViewDelayHours(): Promise<number> {
  const { id: tenantId } = await getTenantContext();
  if (!tenantId) {
    throw new Error(
      "getPublicViewDelayHours() has no tenant context — refusing to answer a " +
        "visibility question for an unknown tenant. Ensure the request is routed " +
        "through /{slug}/... so x-tenant-id is set."
    );
  }
  const parsed = Number((await getTenantSetting("publicViewDelayHours", tenantId)) ?? "0");
  return isValidDelayHours(parsed) ? parsed : 0;
}

/**
 * Everything `isPubliclyVisible()` needs about the district: the delay and the
 * zone a meeting's "6:00 PM" is read in.
 *
 * The zone is the district's `timeZone` setting through `resolveTimeZone()`
 * (unset or unformattable → Central, so a district that never chose one is
 * unchanged). It used to be Central outright, which made the gate disagree with
 * the dashboard's countdown by the zone difference: an Eastern district's
 * agenda opened an hour later than the bar said. Callers must take the zone
 * from here rather than reach for a default — a read that fails REJECTS, it
 * does not quietly fall back to Central, because for a district west of
 * Central that fallback would open the agenda early on a privacy gate.
 *
 * With no delay the zone is never consulted (`isPubliclyVisible` returns true
 * before it), so the read is skipped and DEFAULT_TIME_ZONE is returned as an
 * unused placeholder.
 */
export async function getPublicViewGate(): Promise<{ delayHours: number; timeZone: string }> {
  const delayHours = await getPublicViewDelayHours(); // throws with no tenant context
  if (!delayHours) return { delayHours, timeZone: DEFAULT_TIME_ZONE };
  const tenantId = await getTenantId();
  if (!tenantId) {
    throw new Error(
      "getPublicViewGate() has no tenant context — refusing to answer a " +
        "visibility question for an unknown tenant."
    );
  }
  const timeZone = resolveTimeZone(await getTenantSetting(TIME_ZONE_SETTING_KEY, tenantId));
  return { delayHours, timeZone };
}

/** Get district name from settings table */
export async function getDistrictName(): Promise<string | null> {
  // Root layout calls this on every request (including unslugged multi-tenant
  // /login). Refuse to open a tenant DB when there is no request tenant —
  // getTenantDb() would throw, and single-tenant fallback to an unprovisioned
  // DEFAULT_TENANT_SLUG is what surfaces as "has no stored connection string".
  const tenantId = await getTenantId();
  if (!tenantId) return null;
  // Through the settings cache rather than its own SELECT, so it shares the
  // one batched read the root layout does for the brand keys instead of adding
  // a fifth round trip of its own. `districtName` has no env fallback, so the
  // resolved value is identical to the raw row.
  return getTenantSetting("districtName", tenantId);
}
