import {
  pgTable,
  text,
  varchar,
  integer,
  boolean,
  timestamp,
  uuid,
  pgEnum,
  primaryKey,
  unique,
  uniqueIndex,
  index,
  jsonb,
  customType,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import type { AdapterAccountType } from "next-auth/adapters";

/**
 * pgvector column, fixed at the 1024 dimensions Voyage's `voyage-4` embedding
 * model returns. Drizzle has no native pgvector type, so this maps `number[]`
 * in application code to pgvector's text form `"[a,b,c]"` on the wire.
 *
 * Requires `CREATE EXTENSION vector` — applied by the tenant migration that
 * precedes the policy_chunks table. See CLAUDE.md on migration ordering.
 */
export const vector1024 = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return "vector(1024)";
  },
  toDriver(value: number[]): string {
    return `[${value.join(",")}]`;
  },
  fromDriver(value: string): number[] {
    return value
      .replace(/^\[|\]$/g, "")
      .split(",")
      .filter((s) => s.length > 0)
      .map(Number);
  },
});

// --- Enums ---
// Role hierarchy (highest → lowest privilege):
//   SUPERUSER    — Full system access: create/edit/delete meetings, manage users, settings, AI prompts
//   ADMIN        — Settings management, Drive import, same as SUPERUSER for most operations
//   STAFF        — Create agenda items in public sections, advance own items DRAFT → READY_TO_PUBLISH
//   BOARD_PRESIDENT — View review meetings, view private sections. No drafts.
//   BOARD_MEMBER — View private sections, and review meetings when the district's
//                  reviewPreviewAudience setting includes the whole board. No drafts:
//                  DRAFT is the agenda writers' working state (see canViewDraftMeeting).
//   READER       — Authenticated read-only access to published meetings. Same view as an
//                  unauthenticated visitor (no drafts, no review, no private sections/attachments,
//                  no AI summaries). Exists so districts that set hideFromPublic = true can grant
//                  a named individual (e.g. union president) access without exposing the archive.
//   PUBLIC       — View published, non-private content only
export const roleEnum = pgEnum("role", [
  "PLATFORM_ADMIN",
  "SUPERUSER",
  "ADMIN",
  "STAFF",
  "BOARD_PRESIDENT",
  "BOARD_MEMBER",
  "READER",
  "PUBLIC",
]);

export const meetingTypeEnum = pgEnum("meeting_type", [
  "REGULAR",
  "SPECIAL",
  "COMMITTEE",
  "COMMITTEE_OF_THE_WHOLE",
  "NOTICE_OF_QUORUM",
]);

// Meeting lifecycle: DRAFT → REVIEW → PUBLISHED (transitions via the publish endpoint)
// REVIEW status allows board presidents to see meetings before they're published
export const meetingStatusEnum = pgEnum("meeting_status", [
  "DRAFT",
  "REVIEW",
  "PUBLISHED",
  "ARCHIVED",
]);

// Categorizes how a recommendedAction should be presented and tracked in minutes.
export const recommendedActionTypeEnum = pgEnum("recommended_action_type", [
  "MOTION",
  "STATEMENT",
  "ROLL_CALL",
]);

// Agenda item workflow: DRAFT → READY_TO_PUBLISH
// Staff can advance their own items; SUPERUSER/ADMIN can do any transition.
export const itemStatusEnum = pgEnum("item_status", [
  "DRAFT",
  "READY_TO_PUBLISH",
]);

export const jobStatusEnum = pgEnum("job_status", [
  "PENDING",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
]);

export const jobTypeEnum = pgEnum("job_type", [
  "SUMMARY",
  "PODCAST",
  "AUTO_MINUTES",
  // Targeted item-level AI reviews (agendaItemReviews.kind). jobs.step carries
  // which kind ("legal", "learning", "contract") the same way PODCAST uses
  // step to distinguish "script" from other podcast stages.
  "AGENDA_ITEM_REVIEW",
]);

// Indexing lifecycle of an uploaded policy manual. PENDING is the gap between
// the row being written and the durable workflow picking it up; ERROR keeps the
// row (and its Drive file) so an admin can read the message and reindex.
export const policyDocumentStatusEnum = pgEnum("policy_document_status", [
  "PENDING",
  "PROCESSING",
  "READY",
  "ERROR",
]);

// A job one Library document has been given, beyond being searchable. Each
// targeted review that grounds on a single named document names its role
// here, and a superuser assigns it from Settings → Library. At most one
// document may hold a given role (partial unique index on the column).
//
// This is deliberately a role rather than one boolean per review kind: the
// first version of it was `is_teacher_contract`, and a second review needing
// its own document would have made that two booleans, then three — each with
// its own index, its own PATCH branch, and nothing stopping a document from
// holding two contradictory ones.
export const policyDocumentRoleEnum = pgEnum("policy_document_role", [
  // The teacher collective bargaining agreement — grounds the Contract review.
  "TEACHER_CONTRACT",
  // Strategic plan, school improvement plan, portrait of a graduate: whatever
  // the district treats as its statement of what it is trying to achieve.
  // Grounds the Learning review's alignment flags.
  "LEARNING_PLAN",
]);

// ── Users & Auth tables ──────────────────────────────────────────────
//
// This schema describes ONE tenant's database (database-per-tenant). There is
// no tenants table and no tenant_id columns here — isolation is physical. The
// tenant registry (slug, plan, Neon project, connection string) lives in the
// control DB (./control-schema.ts).

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: varchar("email", { length: 255 }).notNull().unique(),
  name: varchar("name", { length: 255 }).notNull(),
  image: text("image"),
  emailVerified: timestamp("email_verified", { mode: "date" }),
  // The user's role within THIS tenant (each tenant DB has its own users).
  // PLATFORM_ADMIN is never stored — platform admins are defined by env vars
  // (PLATFORM_ADMIN_EMAIL / PLATFORM_ADMIN_PASSWORD_HASH) and have no DB row.
  role: roleEnum("role").default("STAFF"),
  secondaryEmail: varchar("secondary_email", { length: 255 }),
  passwordHash: text("password_hash"),
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  // When the password was last set or reset. Every session that began before
  // it is refused (`sessionPredatesPasswordChange`, checked in resolveAuth and
  // the jwt callback), so changing a password signs that person out everywhere.
  // Null: never changed since this column existed.
  passwordChangedAt: timestamp("password_changed_at", { mode: "date" }),
  // Last time this user made an authenticated request (throttled write in the
  // jwt callback). Unlike loginHistory, this reflects ongoing activity, not just
  // sign-in — answers "did this person use the platform today?". Nullable: rows
  // created before this column existed stay null until the user's next request.
  lastSeenAt: timestamp("last_seen_at", { mode: "date" }),
  // E.164 number the phone briefing dials ("+16305551234"). Written only by the
  // user themselves, from the "Call me about this meeting" dialog — asking for
  // the call is the consent to be called, so an admin never sets it. Nullable:
  // most users will never use the feature.
  phone: varchar("phone", { length: 20 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Auth.js tables
export const accounts = pgTable(
  "accounts",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: varchar("type", { length: 255 }).$type<AdapterAccountType>().notNull(),
    provider: varchar("provider", { length: 255 }).notNull(),
    providerAccountId: varchar("provider_account_id", { length: 255 }).notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: varchar("token_type", { length: 255 }),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: varchar("session_state", { length: 255 }),
  },
  (account) => [
    primaryKey({ columns: [account.provider, account.providerAccountId] }),
  ]
);

export const sessions = pgTable("sessions", {
  sessionToken: varchar("session_token", { length: 255 }).primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { mode: "date" }).notNull(),
});

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: varchar("identifier", { length: 255 }).notNull(),
    token: varchar("token", { length: 255 }).notNull(),
    expires: timestamp("expires", { mode: "date" }).notNull(),
  },
  (vt) => [
    primaryKey({ columns: [vt.identifier, vt.token] }),
  ]
);

// ── Core data tables (tenant-scoped) ─────────────────────────────────

// Google Drive folder lifecycle:
//   driveFolderId         — Created on meeting create, named "Draft - YYYY-MM-DD Title";
//                           renamed to "YYYY-MM-DD Title" on publish.
//   publicPacketDriveId   — Drive ID of the generated public agenda packet PDF
//   boardPacketDriveId    — Drive ID of the generated board (includes private content) packet PDF
//   publishedAgendaDriveId — Drive ID of the public agenda PDF written into the
//                           meeting folder at publish (docs/published-agenda.md).
//                           The durable record of what was posted: updated in
//                           place on republish, left alone on unpublish.
//                           Deliberately a NEW column rather than a reuse of the
//                           two above, which nothing writes — see the note at
//                           the end of docs/published-agenda.md.
//   publicRecordAgendaDriveId — Drive ID of the SAME agenda PDF, additionally
//                           copied into the tenant-wide "Public Record" folder
//                           (a flat, single folder under driveRootFolderId
//                           holding every meeting's agenda and approved
//                           minutes) so the secretary has one place to pull
//                           the district's whole retention record from,
//                           instead of walking every meeting folder. Updated
//                           in place on republish, same as
//                           publishedAgendaDriveId.
export const meetings = pgTable(
  "meetings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    title: varchar("title", { length: 500 }).notNull(),
    type: meetingTypeEnum("type").notNull().default("REGULAR"),
    date: varchar("date", { length: 10 }).notNull(), // YYYY-MM-DD
    time: varchar("time", { length: 20 }).notNull(),
    location: varchar("location", { length: 500 }).notNull(),
    status: meetingStatusEnum("status").notNull().default("DRAFT"),
    driveFolderId: text("drive_folder_id"),
    publicPacketDriveId: text("public_packet_drive_id"),
    boardPacketDriveId: text("board_packet_drive_id"),
    publishedAgendaDriveId: text("published_agenda_drive_id"),
    publicRecordAgendaDriveId: text("public_record_agenda_drive_id"),
    // Hash of the attachment set at the time the cached board packet was
    // generated. Compared at download time against the current attachment
    // set — mismatch means the cached PDF is stale and must be regenerated.
    boardPacketSignature: text("board_packet_signature"),
    autoMinutesSubmittedAt: timestamp("auto_minutes_submitted_at"),
    podcastScript: text("podcast_script"),
    podcastAudioDriveId: text("podcast_audio_drive_id"),
    summaryPdfDriveId: text("summary_pdf_drive_id"),
    aiSummaryVisibleToBoard: boolean("ai_summary_visible_to_board").notNull().default(false),
    podcastAudioVisibleToBoard: boolean("podcast_audio_visible_to_board").notNull().default(false),
    /** Whether board members get the AI review call on this meeting. Default on:
     *  the call was available before this toggle existed. Editors ignore it. */
    phoneBriefingVisibleToBoard: boolean("phone_briefing_visible_to_board").notNull().default(true),
    /**
     * A committee meeting: the people voting are not the board roster (staff,
     * community members, a different set each time), so the minutes editors
     * hide the motion and roll-call fields and the secretary records motions
     * and attendance in the notes. Anything already recorded in those fields
     * stays in the rows (switching back brings it back); the exports leave it
     * out while this is on. Set from the Tools menu.
     */
    motionsInNotes: boolean("motions_in_notes").notNull().default(false),
    /**
     * When the meeting was most recently published, set by
     * POST /api/meetings/[id]/publish. `updatedAt` cannot answer this — it
     * moves on every edit — and nothing else in the row records the moment the
     * agenda became visible to the board. Null on meetings published before
     * this column existed, and on meetings never published. Set on FIRST
     * publication and left alone by later re-publishes — the publish route has
     * no already-published guard, and a typo fix must not reset the window.
     * Unpublishing clears it, so a genuine re-publication starts fresh.
     */
    publishedAt: timestamp("published_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("meetings_status_date_idx").on(table.status, table.date),
    // Archive search matches `title ILIKE '%term%'`. A leading wildcard cannot
    // use a btree index, so that was a sequential scan of every meeting the
    // district has ever held, on every keystroke-submitted search. A trigram
    // index is the one kind that answers an unanchored LIKE.
    index("meetings_title_trgm_idx").using("gin", sql`${table.title} gin_trgm_ops`),
  ]
);

export const sections = pgTable(
  "sections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    meetingId: uuid("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 500 }).notNull(),
    sortOrder: integer("sort_order").notNull(),
    description: text("description").default(""),
    motion: text("motion").default(""),
    motionIsReady: boolean("motion_is_ready").notNull().default(false),
    descriptionIsPrivate: boolean("description_is_private").notNull().default(false),
    descriptionIsReady: boolean("description_is_ready").notNull().default(false),
    isPrivate: boolean("is_private").notNull().default(false),
    motionSortOrder: integer("motion_sort_order").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("sections_meeting_id_idx").on(table.meetingId),
    index("sections_title_trgm_idx").using("gin", sql`${table.title} gin_trgm_ops`),
  ]
);

export const agendaItems = pgTable(
  "agenda_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sectionId: uuid("section_id")
      .notNull()
      .references(() => sections.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 500 }).notNull(),
    description: text("description").notNull().default(""),
    recommendedAction: text("recommended_action").notNull().default(""),
    recommendedActionType: recommendedActionTypeEnum("recommended_action_type")
      .notNull()
      .default("MOTION"),
    sortOrder: integer("sort_order").notNull(),
    status: itemStatusEnum("status").notNull().default("DRAFT"),
    // Item-level privacy. Items inside a private section are already hidden
    // for unauthorized users; this flag lets a single item have its content
    // hidden (title still shown) inside an otherwise-public section.
    isPrivate: boolean("is_private").notNull().default(false),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    // The hand-typed Private note (board-only context a staffer writes
    // themselves). Historically also doubled as the AI-generated board
    // summary target, which meant Summary Maker treated a terse hand-typed
    // note as "already summarized" and skipped the item. `itemSummary` below
    // is the separate field for that now — this one is purely the note.
    aiSummary: text("ai_summary"),
    aiSummaryAt: timestamp("ai_summary_at"),
    // The AI-generated board summary: written by Summary Maker / the
    // meeting-summary workflow and read into the Board Summary PDF. Never
    // touched by the Private note's own hand-edit or per-item AI helper.
    itemSummary: text("item_summary"),
    itemSummaryAt: timestamp("item_summary_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("agenda_items_section_id_idx").on(table.sectionId),
    // `description` is the expensive one: it holds the item's full rich-text
    // body, so the unindexed scan read every agenda item's prose per search.
    index("agenda_items_title_trgm_idx").using("gin", sql`${table.title} gin_trgm_ops`),
    index("agenda_items_description_trgm_idx").using(
      "gin",
      sql`${table.description} gin_trgm_ops`
    ),
  ]
);

// Targeted AI reviews: additional, opt-in lenses on a single agenda item
// beyond the Private note (aiSummary) and the AI-generated board summary
// (itemSummary) — a legal risk flag, a teaching-and-learning research note, a
// teacher-contract conflict check, and the questions a board member is likely
// to ask about the item.
// One row per (item, kind); regenerating overwrites rather than versioning.
// Board-only by construction, same as aiSummary — there is no audience column
// because nothing here is ever public yet; add one if a public-facing kind
// (e.g. a plain-language community summary) is ever built.
export const agendaItemReviewKindEnum = pgEnum("agenda_item_review_kind", [
  "LEGAL",
  "LEARNING",
  "CONTRACT",
  "QUESTIONS",
]);

export const agendaItemReviews = pgTable(
  "agenda_item_reviews",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    agendaItemId: uuid("agenda_item_id")
      .notNull()
      .references(() => agendaItems.id, { onDelete: "cascade" }),
    kind: agendaItemReviewKindEnum("kind").notNull(),
    // {model, text, sources?} — see legal-review.ts. LEGAL/CONTRACT rows
    // written before those reviews moved to one model hold {modelA, modelB}
    // instead; the review tabs render both. Mirrors meetingFeedback.content.
    content: jsonb("content").notNull(),
    generatedAt: timestamp("generated_at").defaultNow().notNull(),
    generatedBy: uuid("generated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique().on(table.agendaItemId, table.kind),
    index("agenda_item_reviews_agenda_item_id_idx").on(table.agendaItemId),
  ]
);

export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    agendaItemId: uuid("agenda_item_id")
      .notNull()
      .references(() => agendaItems.id, { onDelete: "cascade" }),
    fileName: varchar("file_name", { length: 500 }).notNull(),
    description: text("description"),
    driveFileId: varchar("drive_file_id", { length: 255 }),
    // Hosted object storage (Vercel Blob in v1). Exclusive with driveFileId
    // for real files; both null for link/HTML-paste rows.
    storageKey: varchar("storage_key", { length: 1024 }),
    storageProvider: varchar("storage_provider", { length: 32 }),
    mimeType: varchar("mime_type", { length: 255 }).notNull(),
    fileSize: integer("file_size").notNull().default(0),
    sortOrder: integer("sort_order").notNull(),
    isPrivate: boolean("is_private").notNull().default(false),
    // Whether the uploader consented to this file's contents being sent to the
    // LLM. Deliberately independent of isPrivate: much private material is
    // private for optics rather than because it holds student data, and some
    // public-section material (a discipline packet filed in a routine section)
    // is sensitive despite being public. Default false — deny unless someone
    // affirmatively said yes. Every AI path checks this.
    aiConsent: boolean("ai_consent").notNull().default(false),
    url: text("url"),
    // Sanitized HTML for "HTML paste" attachments (mimeType = "text/html-snippet").
    // Rendered in a sandboxed iframe via /api/attachments/[id]/render. Never
    // visible to unauthenticated users regardless of isPrivate.
    htmlContent: text("html_content"),
    aiSummary: text("ai_summary"),
    aiSummaryAt: timestamp("ai_summary_at"),
    // Attachment privacy check (beta `attachmentPrivacyCheckEnabled`,
    // src/lib/attachments/sensitivity.ts): does this file look like a
    // confidential record about an identifiable person?
    //   null      — never checked (uploaded before the beta, or with it off).
    //               Not flagged at publish: flagging every old file would bury
    //               the real ones.
    //   "pending" — the check is running after the upload. Flagged at publish,
    //               and so is a check that never finished.
    //   "high" | "review" | "unknown" — flagged. "low" — not flagged.
    // Reasons are short, generated from redacted text, and never hold names.
    privacyLevel: varchar("privacy_level", { length: 16 }),
    privacyReasons: jsonb("privacy_reasons").$type<string[]>(),
    privacyCheckedAt: timestamp("privacy_checked_at"),
    // Who looked at a flagged file and published anyway, and when. The actor's
    // label (email or name) rather than a user id, so the record stays
    // readable after the account is removed — as disclosureLog does.
    privacyAcknowledgedAt: timestamp("privacy_acknowledged_at"),
    privacyAcknowledgedBy: varchar("privacy_acknowledged_by", { length: 320 }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("attachments_agenda_item_id_idx").on(table.agendaItemId)]
);

// ── Templates (reusable agenda blueprints) ───────────────────────────
//
// A template is a saved blueprint of sections + items used to pre-populate a
// new meeting. Each template is tenant-scoped and named. A template may
// optionally bind to a specific MeetingType, in which case it is the auto-
// applied template when a meeting of that type is created. At most one
// template per tenant per meeting type may have isDefaultForType = true.
//
// Templates evolved out of the legacy settings keys `defaultSections` and
// `meetingTemplates` — those JSON blobs are migrated into rows in the
// `migrate-templates-from-settings` step on boot.

export const templates = pgTable(
  "templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: varchar("name", { length: 255 }).notNull(),
    // When set, this template is offered as the default for meetings of this
    // type. NULL means "manual pick only". At most one template per
    // meetingType — enforced by partial unique index below.
    meetingType: meetingTypeEnum("meeting_type"),
    // Marks the catch-all "Default" template that's used when no
    // type-specific default exists. At most one — enforced by partial
    // unique index below.
    isDefault: boolean("is_default").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("templates_type_idx").on(table.meetingType),
    uniqueIndex("templates_one_default")
      .on(table.isDefault)
      .where(sql`${table.isDefault} = true`),
    uniqueIndex("templates_one_per_type")
      .on(table.meetingType)
      .where(sql`${table.meetingType} IS NOT NULL`),
  ]
);

export const templateSections = pgTable(
  "template_sections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    templateId: uuid("template_id")
      .notNull()
      .references(() => templates.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 500 }).notNull(),
    description: text("description").default(""),
    motion: text("motion").default(""),
    sortOrder: integer("sort_order").notNull(),
    isPrivate: boolean("is_private").notNull().default(false),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("template_sections_template_idx").on(table.templateId)]
);

export const templateItems = pgTable(
  "template_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sectionId: uuid("section_id")
      .notNull()
      .references(() => templateSections.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 500 }).notNull().default(""),
    description: text("description").notNull().default(""),
    recommendedAction: text("recommended_action").notNull().default(""),
    recommendedActionType: varchar("recommended_action_type", { length: 32 })
      .notNull()
      .default("MOTION"),
    sortOrder: integer("sort_order").notNull(),
    isPrivate: boolean("is_private").notNull().default(false),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("template_items_section_idx").on(table.sectionId)]
);

export const minuteStatusEnum = pgEnum("minute_status", [
  "DRAFT",
  "APPROVED",
]);

// Meeting minutes: editor-created HTML content (via rich text editor).
// Separate from minutesFiles, which are uploaded PDF/document files stored in Drive.
export const minutes = pgTable("minutes", {
  id: uuid("id").defaultRandom().primaryKey(),
  meetingId: uuid("meeting_id")
    .notNull()
    .references(() => meetings.id, { onDelete: "cascade" })
    .unique(),
  content: text("content").notNull().default(""), // HTML from rich text editor
  status: minuteStatusEnum("minute_status").notNull().default("DRAFT"),
  approvedAt: timestamp("approved_at"),
  // Paper minutes editor letterhead overrides — null means "use the meeting /
  // district default". Deliberately not columns on `meetings`: those fields
  // are frozen the moment an agenda is published (notice-freeze.ts), but a
  // secretary still needs to correct how the printed *minutes* record reads.
  headerOrgName: text("header_org_name"),
  headerTitle: text("header_title"),
  headerDate: text("header_date"),
  headerLocation: text("header_location"),
  createdBy: uuid("created_by").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Minutes Mode: per-agenda-item notes + motion/vote tracking captured live
// during a meeting by a SUPERUSER. One row per agenda item. The `votes` JSON
// is a map { [userId]: "yes" | "no" | "abstain" }; `motionByUserId` is the
// user (board member) who made the motion. Distinct from the meeting-level
// `minutes` table — Minutes Mode is structured per-item data, not an HTML
// transcript.
export const itemMinutes = pgTable(
  "item_minutes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    meetingId: uuid("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    agendaItemId: uuid("agenda_item_id")
      .notNull()
      .references(() => agendaItems.id, { onDelete: "cascade" })
      .unique(),
    notes: text("notes").notNull().default(""), // HTML from rich text editor
    motionByUserId: uuid("motion_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    secondedByUserId: uuid("seconded_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    motionText: text("motion_text").notNull().default(""),
    votes: jsonb("votes").notNull().default(sql`'{}'::jsonb`),
    motionResult: varchar("motion_result", { length: 16 }), // "CARRIED" | "FAILED" | null
    // When the board actually acted on this item — stamped server-side the
    // first time a vote-bearing field (votes, mover, seconder, result) lands,
    // and cleared back to null if all of them are cleared again so a redo
    // re-stamps. Deliberately NOT `createdAt`: that row is inserted by the
    // first save of ANY field, so a note typed while waiting for quorum, or a
    // motion first ticked during next-morning review, would date the vote
    // wrongly. Notes and motionText never move this.
    votedAt: timestamp("voted_at"),
    // The item is on the agenda but deliberately left out of the minutes — a
    // pledge of allegiance, or an item a section-level consent motion already
    // covers. Everything written stays in the row (un-skipping brings it
    // back); the editors show the item as skipped and the exports, the status
    // counts and the AI review leave it out.
    skipped: boolean("skipped").notNull().default(false),
    updatedBy: uuid("updated_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("item_minutes_meeting_idx").on(table.meetingId),
  ]
);

// Section-level meeting-runtime notes — distinct from sections.description
// (planning data). One row per section, captured during the meeting by Minutes
// Mode. Mirrors itemMinutes: notes plus motion/vote tracking for a section-level
// recommended action (sections.motion). The `votes` JSON is a map
// { [userId]: "yes" | "no" | "abstain" }.
export const sectionMinutes = pgTable(
  "section_minutes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    meetingId: uuid("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    sectionId: uuid("section_id")
      .notNull()
      .references(() => sections.id, { onDelete: "cascade" })
      .unique(),
    notes: text("notes").notNull().default(""), // HTML from rich text editor
    motionByUserId: uuid("motion_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    secondedByUserId: uuid("seconded_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    motionText: text("motion_text").notNull().default(""),
    votes: jsonb("votes").notNull().default(sql`'{}'::jsonb`),
    motionResult: varchar("motion_result", { length: 16 }), // "CARRIED" | "FAILED" | null
    // When the board actually acted on this item — stamped server-side the
    // first time a vote-bearing field (votes, mover, seconder, result) lands,
    // and cleared back to null if all of them are cleared again so a redo
    // re-stamps. Deliberately NOT `createdAt`: that row is inserted by the
    // first save of ANY field, so a note typed while waiting for quorum, or a
    // motion first ticked during next-morning review, would date the vote
    // wrongly. Notes and motionText never move this.
    votedAt: timestamp("voted_at"),
    updatedBy: uuid("updated_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("section_minutes_meeting_idx").on(table.meetingId),
  ]
);

// Uploaded minutes files stored in Google Drive (distinct from the `minutes` table which holds HTML).
export const minutesFiles = pgTable("minutes_files", {
  id: uuid("id").defaultRandom().primaryKey(),
  meetingId: uuid("meeting_id")
    .notNull()
    .references(() => meetings.id, { onDelete: "cascade" }),
  fileName: varchar("file_name", { length: 500 }).notNull(),
  driveFileId: varchar("drive_file_id", { length: 255 }),
  storageKey: varchar("storage_key", { length: 1024 }),
  storageProvider: varchar("storage_provider", { length: 32 }),
  // Drive ID of this same file, additionally copied into the tenant-wide
  // "Public Record" folder — see the comment above `meetings` for what that
  // folder is. Only ever set while isPrivate is false; cleared (and the
  // Drive copy trashed) if the file is later marked private, populated
  // (fetched fresh) if a private file is later marked public.
  publicRecordDriveId: varchar("public_record_drive_id", { length: 255 }),
  mimeType: varchar("mime_type", { length: 255 }).notNull(),
  fileSize: integer("file_size").notNull().default(0),
  url: text("url"),
  isPrivate: boolean("is_private").notNull().default(false),
  uploadedBy: uuid("uploaded_by").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
},
  (table) => [
    // The archive list runs `EXISTS (SELECT 1 FROM minutes_files mf WHERE
    // mf.meeting_id = meetings.id ...)` once per row. Postgres does not index a
    // foreign key for you, so that was a sequential scan of this table per
    // meeting on the superuser Archive tab. Its sibling `minutes` was already
    // covered — its meeting_id carries a UNIQUE constraint, and a unique
    // constraint IS an index — which is exactly why this one was easy to miss.
    index("minutes_files_meeting_id_idx").on(table.meetingId),
  ]
);

// This tenant's settings. Platform-level settings live in the control DB
// (`platformSettings` in ./control-schema.ts) — a different database, so the
// bug class "platform key accidentally written into a tenant" is
// structurally unrepresentable.
export const settings = pgTable(
  "settings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    key: varchar("key", { length: 255 }).notNull(),
    value: text("value").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique().on(table.key),
  ]
);

// ── Settings audit (who changed which district setting, when) ─────────
//
// `settings.updated_at` cannot answer this: the Settings page saves every
// field it manages in one batch and stamps them all, so it records the last
// save of the page, not the last change of the value. This table records a
// row per key whose value actually changed, written in the same transaction
// as the change (src/lib/settings-audit-server.ts) so there is no change
// without a record and no record without a change.
//
// Like `disclosureLog`, it carries NO foreign keys and denormalizes the
// actor: an audit row has to outlive the user who made it.
export const settingsAudit = pgTable(
  "settings_audit",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    key: varchar("key", { length: 255 }).notNull(),
    /** Null when the key had no row before — a first write, not a change from "". */
    oldValue: text("old_value"),
    newValue: text("new_value"),
    /**
     * True when the values were withheld: an image (data URL) or something over
     * the size cap. The row still says the key changed, by whom and when.
     */
    redacted: boolean("redacted").notNull().default(false),
    /** The real person: the impersonator, when the session was acting as someone. */
    actorUserId: uuid("actor_user_id"),
    /** Email or name captured at the time, so the row reads after the user is gone. */
    actorLabel: varchar("actor_label", { length: 255 }),
    /** Set only when the actor was impersonating: who they were acting as. */
    actingAsLabel: varchar("acting_as_label", { length: 255 }),
    /** What wrote it: `settings_page` | `billing_upgrade` (see SettingsAuditSource). */
    source: varchar("source", { length: 50 }).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("settings_audit_key_created_idx").on(table.key, table.createdAt),
    index("settings_audit_created_at_idx").on(table.createdAt),
  ]
);

// Configurable AI prompt templates for this tenant.
export const prompts = pgTable(
  "prompts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    key: varchar("key", { length: 100 }).notNull(),
    value: text("value").notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique().on(table.key),
  ]
);

export const summaryVersionEnum = pgEnum("summary_version", [
  "PUBLIC",
  "BOARD",
]);

export const meetingSummaries = pgTable(
  "meeting_summaries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    meetingId: uuid("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    version: summaryVersionEnum("version").notNull(),
    content: text("content").notNull(),
    generatedAt: timestamp("generated_at").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique().on(table.meetingId, table.version),
  ]
);

export const meetingFeedback = pgTable(
  "meeting_feedback",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    meetingId: uuid("meeting_id")
      .notNull()
      .unique()
      .references(() => meetings.id, { onDelete: "cascade" }),
    content: jsonb("content").notNull(),
    /** Acknowledged findings (FeedbackAck[]). Kept outside `content` so they
        survive regeneration — the upsert only replaces content/model. */
    acks: jsonb("acks").notNull().default([]),
    model: varchar("model", { length: 100 }),
    generatedAt: timestamp("generated_at").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  }
);

/**
 * AI Minutes Review — the minutes editor's counterpart to `meetingFeedback`.
 *
 * One row per meeting, holding the review that compared the secretary's draft
 * minutes against the AI Minute Maker run for the same meeting. Deliberately
 * its own table rather than a `kind` column on `meeting_feedback`: the two
 * reviews read different corpora, carry different finding categories, and a
 * secretary re-running one must never clear the other's acknowledgements.
 */
/**
 * Minutes exported to a Google Doc, so "Open in Google" reopens the document
 * it made last time instead of leaving a new copy in Drive on every click.
 *
 * Keyed by user as well as meeting, and that is the whole reason this is a
 * table rather than a column on `minutes`. The two destinations have
 * different audiences: a doc written into the district's meeting folder is
 * in a Shared Drive and every SUPERUSER can open it, so the first export
 * serves everyone (`location = "district"`, and the lookup ignores which
 * user made it). A doc written into someone's personal My Drive is theirs
 * alone — `drive.file` scope does not even let the app see another user's —
 * so a second SUPERUSER pressing the same button has to get their own copy.
 * One row per meeting would hand them a link they cannot open.
 */
export const minutesGoogleDocs = pgTable(
  "minutes_google_docs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    meetingId: uuid("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    /** Who exported it. Read for the personal case, recorded for both. */
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** "district" (the meeting's Drive folder) or "personal" (their My Drive). */
    location: varchar("location", { length: 16 }).notNull(),
    driveFileId: varchar("drive_file_id", { length: 255 }).notNull(),
    webViewLink: text("web_view_link").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    unique().on(table.meetingId, table.userId, table.location),
    index("minutes_google_docs_meeting_idx").on(table.meetingId),
  ]
);

/**
 * Minutes finalized in BoardDrive — the in-app alternative to the Google Doc
 * export, chosen per district by `minutesFinishIn`. One row per meeting: at
 * finalize the draft fields are assembled into this one document and frozen
 * (`src/lib/minutes/frozen.ts`), and from then on this HTML is the record.
 *
 * Its own table rather than reusing `minutes.content`: that row is served to
 * any member once its status is APPROVED, and this document carries closed
 * session exactly as the .docx does.
 */
export const minutesFinalized = pgTable("minutes_finalized", {
  id: uuid("id").defaultRandom().primaryKey(),
  meetingId: uuid("meeting_id")
    .notNull()
    .unique()
    .references(() => meetings.id, { onDelete: "cascade" }),
  html: text("html").notNull(),
  // The header as the secretary left it (MinutesLetterhead). Null until they
  // change it, so the page and exports derive it from the meeting as before.
  letterhead: jsonb("letterhead"),
  finalizedBy: uuid("finalized_by").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const minutesFeedback = pgTable(
  "minutes_feedback",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    meetingId: uuid("meeting_id")
      .notNull()
      .unique()
      .references(() => meetings.id, { onDelete: "cascade" }),
    content: jsonb("content").notNull(),
    /** Acknowledged findings (MinutesReviewAck[]). Outside `content` so they
        survive a re-run — the upsert only replaces content/model. */
    acks: jsonb("acks").notNull().default([]),
    /** The AUTO_MINUTES job whose output the draft was compared against, so a
        stored review can say which AI run it is a reading of. A later run
        supersedes it, which is what makes "re-run" the honest next step. */
    sourceJobId: uuid("source_job_id").references(() => jobs.id, {
      onDelete: "set null",
    }),
    model: varchar("model", { length: 100 }),
    generatedAt: timestamp("generated_at").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  }
);

export const tourCompletions = pgTable(
  "tour_completions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tourId: varchar("tour_id", { length: 100 }).notNull(),
    completedAt: timestamp("completed_at").defaultNow().notNull(),
  },
  (table) => [
    unique().on(table.userId, table.tourId),
    index("tour_completions_user_idx").on(table.userId),
  ]
);

/**
 * Help videos a person has watched — one row per person per guide video,
 * which is what makes each video count once toward the help-video gift card
 * (src/lib/help/rewards.ts). `startedAt` is stamped by the server when play
 * begins; `completedAt` only when the "finished" call arrives at least most of
 * the video's length later. `rewardId` names the card (control DB
 * `help_video_rewards.id`, so not an FK) that spent this view, and is null
 * while the view still counts toward the next one.
 */
export const helpVideoViews = pgTable(
  "help_video_views",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Guide slug — a key of help/videos.json. */
    videoKey: varchar("video_key", { length: 100 }).notNull(),
    startedAt: timestamp("started_at").defaultNow().notNull(),
    completedAt: timestamp("completed_at"),
    rewardId: uuid("reward_id"),
  },
  (table) => [
    unique().on(table.userId, table.videoKey),
    index("help_video_views_user_idx").on(table.userId),
  ]
);

// ── Login history ────────────────────────────────────────────────────

export const loginHistory = pgTable(
  "login_history",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    loginAt: timestamp("login_at").defaultNow().notNull(),
    provider: varchar("provider", { length: 64 }).notNull(),
  },
  (table) => [
    index("login_history_user_idx").on(table.userId),
    index("login_history_login_at_idx").on(table.loginAt),
  ]
);

// ── Disclosure log (AI consent + third-party sends) ──────────────────
//
// Durable record of every decision about, and every actual disclosure of,
// district content to an AI vendor. Exists so a district can answer "was this
// file sent to an AI company, and when" from records rather than inference.
//
// Deliberately carries NO foreign keys. An audit row must outlive the
// attachment, item, and meeting it describes — a cascade delete that erased
// the evidence of a disclosure would defeat the point of keeping it.
export const disclosureLog = pgTable(
  "disclosure_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    attachmentId: uuid("attachment_id"),
    meetingId: uuid("meeting_id"),
    agendaItemId: uuid("agenda_item_id"),
    /** consent_granted | consent_declined | consent_override | ai_sent | redaction_failed */
    event: varchar("event", { length: 50 }).notNull(),
    aiConsent: boolean("ai_consent").notNull().default(false),
    /** Who uploaded the file and answered the consent questions. */
    actorUserId: uuid("actor_user_id"),
    /**
     * The actor's email or name captured at the time of the event. Denormalized
     * on purpose: an audit row has to stay answerable after the user row is
     * deleted, and a dangling uuid answers nothing.
     */
    actorLabel: varchar("actor_label", { length: 255 }),
    /** Set only on consent_override — who authorized AI on closed-session content. */
    overrideByUserId: uuid("override_by_user_id"),
    /** Privacy state at the moment of the event, not as it stands now. */
    wasPrivate: boolean("was_private").notNull().default(false),
    provider: varchar("provider", { length: 50 }),
    model: varchar("model", { length: 100 }),
    /**
     * What redaction removed, per info type, as
     * `{ PERSON: { total: 5, distinct: 2 }, US_SSN: { total: 1, distinct: 1 } }`.
     *
     * Counts only — never the values. Storing the redacted strings would move
     * the student's name and identifiers into a long-retention audit table,
     * recreating the exposure redaction just removed. "Two distinct people
     * named five times" is the most detail that can be kept safely.
     */
    piiCounts: jsonb("pii_counts"),
    detail: text("detail"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("disclosure_log_attachment_idx").on(table.attachmentId),
    index("disclosure_log_meeting_idx").on(table.meetingId),
    index("disclosure_log_created_at_idx").on(table.createdAt),
  ]
);

// ── Jobs table (background pipelines) ────────────────────────────────

/** Status values mirroring the job_status pg enum, exported for TS callers. */
export type JobStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED";

/** Step labels written to jobs.step by the in-house minutes pipeline. */
export type JobStep =
  | "resolve-transcript"
  | "generate-minutes"
  | "compare-minutes"
  | "build-docx"
  // Banking the generated minutes, which happens BEFORE delivery — a failed
  // email must not discard them. See runMinutesPipelineInner.
  | "save-result"
  | "send-email";

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    meetingId: uuid("meeting_id")
      .references(() => meetings.id, { onDelete: "cascade" }),
    // Item-scoped jobs (AGENDA_ITEM_REVIEW) additionally carry the item, so
    // the GET route can find "the latest job for this item + kind" directly
    // rather than filtering meeting-wide jobs by payload content.
    agendaItemId: uuid("agenda_item_id")
      .references(() => agendaItems.id, { onDelete: "cascade" }),
    type: jobTypeEnum("type").notNull(),
    status: jobStatusEnum("job_status").notNull().default("PENDING"),
    step: varchar("step", { length: 64 }), // e.g. "resolve-transcript", "generate-minutes"
    payload: text("payload").notNull(), // JSON with input details
    result: text("result"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    startedAt: timestamp("started_at"),
    completedAt: timestamp("completed_at"),
  },
  (table) => [
    index("jobs_status_idx").on(table.status),
    index("jobs_meeting_idx").on(table.meetingId),
    index("jobs_agenda_item_idx").on(table.agendaItemId),
  ]
);

// ── Phone briefings ──────────────────────────────────────────────────

/**
 * One outbound "call me about this meeting" phone call (src/ee/voice).
 *
 * The row is the call's whole server-side state: the signed call token names
 * it, Twilio's status callbacks update it, and the voice bridge reads the
 * session config through it. It holds no transcript and no audio on purpose —
 * a stored transcript of a board member's questions is a public record the
 * district would then have to produce, and nothing here needs one.
 *
 * `status` is a varchar, not a pg enum: it mirrors Twilio's call-status
 * vocabulary (plus our own "voicemail"), which Twilio is free to extend.
 */
export const phoneCalls = pgTable(
  "phone_calls",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /**
     * What the call is for (`PhoneCallKind`, src/ee/voice/call-kinds.ts): "briefing" is about one
     * meeting; "feature_request" is a superuser telling the BoardDrive team
     * what they need, and has no meeting.
     */
    kind: varchar("kind", { length: 32 }).notNull().default("briefing"),
    /** Set for every briefing; null for a call that is not about a meeting. */
    meetingId: uuid("meeting_id").references(() => meetings.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    toNumber: varchar("to_number", { length: 20 }).notNull(),
    status: varchar("status", { length: 32 }).notNull().default("queued"),
    twilioCallSid: varchar("twilio_call_sid", { length: 64 }),
    /** Set when the bridge fetched the session, i.e. the AI actually spoke. */
    connectedAt: timestamp("connected_at"),
    endedAt: timestamp("ended_at"),
    durationSeconds: integer("duration_seconds"),
    errorMessage: text("error_message"),
    /**
     * Feature-request calls: when the summary was emailed. Claimed with a
     * conditional UPDATE so a model that calls the save tool twice sends one
     * email. The summary itself is not stored.
     */
    resultSentAt: timestamp("result_sent_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("phone_calls_user_created_idx").on(table.userId, table.createdAt),
    index("phone_calls_meeting_idx").on(table.meetingId),
  ]
);

/**
 * Connections from an outside chat assistant (claude.ai, ChatGPT, grok.com)
 * to the MCP connector (services/mcp-server, src/lib/mcp).
 *
 * One row per connection a person approved on the consent screen. It holds the
 * current access token and refresh token — only their SHA-256, never the
 * plaintext — and the app resolves the access token to this row's user and
 * re-checks that user's role on every call. Refreshing rotates both hashes.
 * Revoking (the person's own "Remove", or a demotion below the connector
 * audience) sets `revokedAt` rather than deleting, so the list keeps a record
 * of which connections existed. Deleting the user cascades.
 */
export const mcpTokens = pgTable(
  "mcp_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The assistant's name as it registered itself ("Claude", "ChatGPT"). */
    name: varchar("name", { length: 100 }).notNull(),
    /** Hex SHA-256 of the current access token. */
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    /** The first characters of the access token's secret, for telling rows apart in logs. */
    hint: varchar("hint", { length: 16 }).notNull(),
    /** OAuth client id the connection was granted to; a refresh must present the same one. */
    clientId: text("client_id"),
    /** When the current access token stops working. Null only for rows minted before OAuth. */
    expiresAt: timestamp("expires_at"),
    /** Hex SHA-256 of the current refresh token. */
    refreshTokenHash: varchar("refresh_token_hash", { length: 64 }).unique(),
    /** The connection ends here unless refreshed; each refresh moves it out again. */
    refreshExpiresAt: timestamp("refresh_expires_at"),
    lastUsedAt: timestamp("last_used_at"),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("mcp_tokens_user_idx").on(table.userId)]
);

/**
 * One-time OAuth authorization codes for the MCP connector: written when a
 * person clicks Allow on the consent screen, exchanged once at the token
 * endpoint within five minutes (with the PKCE verifier), then dead.
 */
export const mcpOauthCodes = pgTable("mcp_oauth_codes", {
  id: uuid("id").defaultRandom().primaryKey(),
  codeHash: varchar("code_hash", { length: 64 }).notNull().unique(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  clientId: text("client_id").notNull(),
  clientName: varchar("client_name", { length: 100 }).notNull(),
  redirectUri: text("redirect_uri").notNull(),
  /** base64url SHA-256 of the client's PKCE verifier (S256 only). */
  codeChallenge: varchar("code_challenge", { length: 128 }).notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ── Minutes transcripts ──────────────────────────────────────────────

/** Where a stored transcript came from. Mirrors `MinuteInput["kind"]` in
 *  src/ee/minutes/pipeline.ts — a new input kind there needs a value here. */
export const transcriptSourceEnum = pgEnum("transcript_source", [
  "youtube",
  "audio-drive",
  "transcript",
  "audio-hosted",
]);

/**
 * The verbatim transcript behind one AI Minute Maker run.
 *
 * Split on purpose: the timestamped segments live here as jsonb, the text body
 * lives in hosted object storage and this row only points at it.
 *
 * The segments are the half that gets *queried*. Regenerating one agenda
 * section without re-transcribing means slicing the transcript to that
 * section's time range, which is a structural read over
 * `[{ start, end, text, speaker }]` — a jsonb column keeps that one SQL read
 * against a row Postgres can hold inline, instead of a download-and-parse of
 * an object in a bucket. The text body is the other half: it is only ever
 * read whole, and it is big — two hours of speech runs well past 100KB, and a
 * column that size is dragged along by every `select *` over this table and
 * copied into every branch, backup and replication stream of the district's
 * database. Hosted storage already holds this district's other large objects
 * under `tenants/{tenantId}/…` with `access: "private"`, so it holds this one.
 *
 * One row per JOB, not per meeting. A meeting can be transcribed more than
 * once — a re-run after a bad recording, a second pass at another detail level
 * — and each run's transcript is the evidence behind the minutes THAT run
 * produced. Keyed per meeting, a re-run would overwrite the transcript an
 * already-approved set of minutes was drafted from, which is the one thing a
 * verbatim record must not do. `meeting_transcripts_meeting_idx` keeps "the
 * latest transcript for this meeting" cheap, and the unique on `job_id` stops
 * a pipeline that somehow persists twice from leaving two rows for one run.
 */
export const meetingTranscripts = pgTable(
  "meeting_transcripts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    meetingId: uuid("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    // Nullable + `set null` rather than `cascade`: the transcript outlives the
    // job row that produced it. A job is a progress record and is disposable;
    // this is the meeting's verbatim record, and deleting one should never
    // take the other with it.
    jobId: uuid("job_id").references(() => jobs.id, { onDelete: "set null" }),
    source: transcriptSourceEnum("source").notNull(),
    /** Length of the recording when the provider reported one. */
    durationSeconds: integer("duration_seconds"),
    /** `TranscriptSegment[]` — empty when the source had no timestamps (an
     *  uploaded transcript file, YouTube captions the provider flattened). */
    segments: jsonb("segments").notNull().default(sql`'[]'::jsonb`),
    /** Denormalised so a caller can tell an empty transcript from an unstored
     *  body without fetching the object. */
    textChars: integer("text_chars").notNull().default(0),
    // Pointer to the text body. NULLABLE, and null is a real state: a district
    // with no Blob store configured still gets the segments and the
    // provenance, it just has no archived body to download. Persisting is a
    // side effect of the pipeline, not its deliverable — see the note at the
    // call site in src/ee/minutes/pipeline.ts.
    //
    // Because the object is written before this row exists, the orphan sweep
    // owns the crash window between the two — which is why this column MUST
    // stay listed in HOSTED_KEY_SOURCES
    // (src/lib/storage/hosted-key-columns.ts). Dropped from that list, every
    // stored transcript body is deleted 24 hours after it is written.
    storageKey: varchar("storage_key", { length: 1024 }),
    storageProvider: varchar("storage_provider", { length: 32 }),
    // The recording itself, kept so the Minute Maker's Transcript dialog can
    // play the part of the meeting an entry was written from.
    //
    // An uploaded file stays where the upload put it (under `incoming/`) and
    // is claimed here only until `audio_expires_at` — 90 days after upload,
    // the district's chosen retention, whatever the minutes' status. After
    // that the orphan sweep stops counting it as in use and deletes it like
    // any other unclaimed upload (HOSTED_KEY_SOURCES carries the expiry
    // condition). A recording picked from Google Drive is never copied: it
    // stays in the district's own Drive under their own retention, and only
    // its file id is kept. Both null: the run had no recording (YouTube, a
    // transcript file, or a run from before this was recorded).
    audioStorageKey: varchar("audio_storage_key", { length: 1024 }),
    audioDriveFileId: varchar("audio_drive_file_id", { length: 256 }),
    audioMimeType: varchar("audio_mime_type", { length: 128 }),
    audioExpiresAt: timestamp("audio_expires_at"),
    // How far the YouTube video runs ahead of the transcript's timestamps, in
    // ms (video time = transcript time + this). A livestream archive often
    // opens on minutes of a waiting screen that its auto-generated captions
    // do not count, so every caption reads early against the video. Nothing
    // on the server can measure the gap — it never hears the video — so the
    // superuser sets it once in the Transcript dialog by clicking a line as
    // they hear it. Zero for every other source.
    videoOffsetMs: integer("video_offset_ms").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("meeting_transcripts_meeting_idx").on(table.meetingId, table.createdAt),
    uniqueIndex("meeting_transcripts_job_idx").on(table.jobId),
  ]
);

/**
 * The meeting's recording, added just to listen to while the minutes are
 * typed — no transcript, no AI. Districts with the Minute Maker get their
 * recording from a run (`meetingTranscripts.audio*` / its YouTube link); this
 * is the same player for everyone else, on every plan.
 *
 * Its own table, not a `meetingTranscripts` row with no segments: several
 * readers take "the meeting's latest transcript" (a Minute Maker re-run on
 * the stored transcript, the segmented workflow), and a recording must never
 * be handed to them as one.
 *
 * Exactly one of the three sources is set. An uploaded file stays where the
 * upload put it (`incoming/minutes-audio/…`) and is claimed only until
 * `audioExpiresAt` — the same 90 days a Minute Maker recording is kept — so
 * `audio_storage_key` MUST stay in HOSTED_KEY_SOURCES with that condition
 * (src/lib/storage/hosted-key-columns.ts). A Drive file stays in the
 * district's Drive; a YouTube link is only a link. Newest row wins; older
 * rows are left to expire.
 */
export const meetingRecordings = pgTable(
  "meeting_recordings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    meetingId: uuid("meeting_id")
      .notNull()
      .references(() => meetings.id, { onDelete: "cascade" }),
    audioStorageKey: varchar("audio_storage_key", { length: 1024 }),
    audioDriveFileId: varchar("audio_drive_file_id", { length: 256 }),
    audioMimeType: varchar("audio_mime_type", { length: 128 }),
    audioExpiresAt: timestamp("audio_expires_at"),
    youtubeUrl: varchar("youtube_url", { length: 512 }),
    createdBy: uuid("created_by"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("meeting_recordings_meeting_idx").on(table.meetingId, table.createdAt)]
);

// ── Relations ────────────────────────────────────────────────────────

export const templatesRelations = relations(templates, ({ many }) => ({
  sections: many(templateSections),
}));

export const templateSectionsRelations = relations(
  templateSections,
  ({ one, many }) => ({
    template: one(templates, {
      fields: [templateSections.templateId],
      references: [templates.id],
    }),
    items: many(templateItems),
  })
);

export const templateItemsRelations = relations(templateItems, ({ one }) => ({
  section: one(templateSections, {
    fields: [templateItems.sectionId],
    references: [templateSections.id],
  }),
}));

export const usersRelations = relations(users, ({ many }) => ({
  agendaItems: many(agendaItems),
  accounts: many(accounts),
  sessions: many(sessions),
  loginHistory: many(loginHistory),
}));

export const loginHistoryRelations = relations(loginHistory, ({ one }) => ({
  user: one(users, {
    fields: [loginHistory.userId],
    references: [users.id],
  }),
}));

export const accountsRelations = relations(accounts, ({ one }) => ({
  user: one(users, {
    fields: [accounts.userId],
    references: [users.id],
  }),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, {
    fields: [sessions.userId],
    references: [users.id],
  }),
}));

export const minutesRelations = relations(minutes, ({ one }) => ({
  meeting: one(meetings, {
    fields: [minutes.meetingId],
    references: [meetings.id],
  }),
  createdByUser: one(users, {
    fields: [minutes.createdBy],
    references: [users.id],
  }),
}));

export const meetingsRelations = relations(meetings, ({ one, many }) => ({
  sections: many(sections),
  minutes: one(minutes),
  minutesFiles: many(minutesFiles),
  summaries: many(meetingSummaries),
  transcripts: many(meetingTranscripts),
}));

export const itemMinutesRelations = relations(itemMinutes, ({ one }) => ({
  meeting: one(meetings, {
    fields: [itemMinutes.meetingId],
    references: [meetings.id],
  }),
  agendaItem: one(agendaItems, {
    fields: [itemMinutes.agendaItemId],
    references: [agendaItems.id],
  }),
  motionByUser: one(users, {
    fields: [itemMinutes.motionByUserId],
    references: [users.id],
  }),
  secondedByUser: one(users, {
    fields: [itemMinutes.secondedByUserId],
    references: [users.id],
  }),
}));

export const sectionMinutesRelations = relations(sectionMinutes, ({ one }) => ({
  meeting: one(meetings, {
    fields: [sectionMinutes.meetingId],
    references: [meetings.id],
  }),
  section: one(sections, {
    fields: [sectionMinutes.sectionId],
    references: [sections.id],
  }),
  motionByUser: one(users, {
    fields: [sectionMinutes.motionByUserId],
    references: [users.id],
  }),
  secondedByUser: one(users, {
    fields: [sectionMinutes.secondedByUserId],
    references: [users.id],
  }),
}));

export const meetingTranscriptsRelations = relations(meetingTranscripts, ({ one }) => ({
  meeting: one(meetings, {
    fields: [meetingTranscripts.meetingId],
    references: [meetings.id],
  }),
  job: one(jobs, {
    fields: [meetingTranscripts.jobId],
    references: [jobs.id],
  }),
}));

export const minutesFilesRelations = relations(minutesFiles, ({ one }) => ({
  meeting: one(meetings, {
    fields: [minutesFiles.meetingId],
    references: [meetings.id],
  }),
  uploadedByUser: one(users, {
    fields: [minutesFiles.uploadedBy],
    references: [users.id],
  }),
}));

export const sectionsRelations = relations(sections, ({ one, many }) => ({
  meeting: one(meetings, {
    fields: [sections.meetingId],
    references: [meetings.id],
  }),
  items: many(agendaItems),
}));

export const agendaItemsRelations = relations(
  agendaItems,
  ({ one, many }) => ({
    section: one(sections, {
      fields: [agendaItems.sectionId],
      references: [sections.id],
    }),
    createdByUser: one(users, {
      fields: [agendaItems.createdBy],
      references: [users.id],
    }),
    attachments: many(attachments),
    reviews: many(agendaItemReviews),
  })
);

export const attachmentsRelations = relations(attachments, ({ one }) => ({
  agendaItem: one(agendaItems, {
    fields: [attachments.agendaItemId],
    references: [agendaItems.id],
  }),
}));

export const agendaItemReviewsRelations = relations(agendaItemReviews, ({ one }) => ({
  agendaItem: one(agendaItems, {
    fields: [agendaItemReviews.agendaItemId],
    references: [agendaItems.id],
  }),
  generatedByUser: one(users, {
    fields: [agendaItemReviews.generatedBy],
    references: [users.id],
  }),
}));

export const meetingSummariesRelations = relations(meetingSummaries, ({ one }) => ({
  meeting: one(meetings, {
    fields: [meetingSummaries.meetingId],
    references: [meetings.id],
  }),
}));

/**
 * Questions asked of the in-app help assistant.
 *
 * Stores the question, never the answer — the answer is reproducible from the
 * corpus, so keeping it would double the sensitive surface for no gain.
 *
 * Two jobs: a per-user daily cap on AI calls (counted straight off this table,
 * so no new infrastructure), and the admin insights view, where the questions
 * people ask are a free list of where the UI is confusing. Rows where
 * `answered` is false are the corpus's own gaps.
 *
 * Rows are user-typed text living in the tenant database. Retention is capped
 * at HELP_QUESTION_RETENTION_DAYS and enforced opportunistically on write.
 */
export const helpQuestions = pgTable(
  "help_questions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Role at asking time — a user's role can change afterwards. */
    role: varchar("role", { length: 32 }).notNull(),
    question: text("question").notNull(),
    /** Route they were on, for reproducing the context of the question. */
    route: varchar("route", { length: 200 }),
    /** Topic ids the answer drew on, comma-separated. Empty when unanswered. */
    citedTopicIds: text("cited_topic_ids"),
    /** False when the corpus did not cover the question — the useful signal. */
    answered: boolean("answered").default(true).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("help_questions_user_idx").on(table.userId),
    index("help_questions_created_idx").on(table.createdAt),
  ]
);

// ── Policy library (Pro) ─────────────────────────────────────────────
//
// A district's board policy manuals, uploaded by a SUPERUSER and queryable by
// every authenticated member. The PDFs live in hosted object storage — always,
// regardless of the district's `fileWritesTo` setting — and Postgres holds only
// extracted text and its embeddings.
//
// Unlike attachments and minutes files, there is no Drive branch here. That
// setting governs a district's *records*, which a public body has good reason
// to keep in their own Drive; a policy manual is source material for a search
// index, and the district still holds the PDF they uploaded. Keeping it hosted
// is also what lets the Library work for a district with no Drive at all, and
// what stops "Disconnect Google Drive" from taking the feature down with it.
//
// A manual may be one file holding 150 policies or five files holding 30 each;
// the shape is the same either way, because policy boundaries are detected at
// index time and recorded per chunk rather than per file.

export const policyDocuments = pgTable(
  "policy_documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Admin-facing label; defaults to the file name, editable on upload. */
    title: varchar("title", { length: 500 }).notNull(),
    fileName: varchar("file_name", { length: 500 }).notNull(),
    // Hosted object storage, always — never Drive. Both NOT NULL because a
    // policy document with no bytes behind it has no reason to exist.
    storageKey: varchar("storage_key", { length: 1024 }).notNull(),
    storageProvider: varchar("storage_provider", { length: 32 }).notNull(),
    mimeType: varchar("mime_type", { length: 255 }).notNull(),
    fileSize: integer("file_size").notNull().default(0),
    totalPages: integer("total_pages"),
    status: policyDocumentStatusEnum("status").notNull().default("PENDING"),
    errorMessage: text("error_message"),
    /** Denormalised so the manage panel can show coverage without a count(). */
    chunkCount: integer("chunk_count").notNull().default(0),
    uploadedBy: uuid("uploaded_by").references(() => users.id, {
      onDelete: "set null",
    }),
    indexedAt: timestamp("indexed_at"),
    // The job this document does for a targeted review, if any — set from the
    // Library admin panel, cleared off whatever held it when a new document
    // is assigned (see the PATCH route). Unlike Legal review, which grounds
    // on whatever the Library's retrieval turns up, a review that grounds on
    // a role reads that one document whole: there is no search query to run
    // against a single authoritative source.
    role: policyDocumentRoleEnum("role"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("policy_documents_status_idx").on(table.status),
    // Makes registration idempotent: a repeated register of the same uploaded
    // object conflicts here instead of creating a second row pointing at it.
    uniqueIndex("policy_documents_storage_key_idx").on(table.storageKey),
    // At most one document per role. NULL is not "a role", so any number of
    // documents may hold none — Postgres does not treat NULLs as equal in a
    // unique index, but the predicate makes that explicit rather than relying
    // on it.
    uniqueIndex("policy_documents_one_per_role")
      .on(table.role)
      .where(sql`${table.role} IS NOT NULL`),
  ]
);

export const policyChunks = pgTable(
  "policy_chunks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => policyDocuments.id, { onDelete: "cascade" }),
    /** e.g. "2:20" — null when the manual doesn't number its policies. */
    policyNumber: varchar("policy_number", { length: 64 }),
    /** e.g. "Powers and Duties of the Board". Carried into the embedding input. */
    policyTitle: varchar("policy_title", { length: 500 }),
    /** 1-based page in the source PDF, so a citation can open the viewer there. */
    pageNumber: integer("page_number").notNull().default(1),
    /** Reading order within the document — drives neighbour expansion. */
    chunkIndex: integer("chunk_index").notNull(),
    chunkText: text("chunk_text").notNull(),
    embedding: vector1024("embedding"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("policy_chunks_document_idx").on(table.documentId),
    index("policy_chunks_document_order_idx").on(table.documentId, table.chunkIndex),
  ]
);

/**
 * Saved questions for the left rail. `result` is the full PolicyAnswer payload
 * so reopening a question rehydrates its citations without re-running retrieval
 * (and without re-billing an LLM call).
 */
export const policyQueries = pgTable(
  "policy_queries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Short label derived from the question, for the rail. */
    title: varchar("title", { length: 200 }).notNull(),
    question: text("question").notNull(),
    result: jsonb("result").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("policy_queries_user_idx").on(table.userId, table.createdAt)]
);

export const policyDocumentsRelations = relations(
  policyDocuments,
  ({ one, many }) => ({
    uploader: one(users, {
      fields: [policyDocuments.uploadedBy],
      references: [users.id],
    }),
    chunks: many(policyChunks),
  })
);

export const policyChunksRelations = relations(policyChunks, ({ one }) => ({
  document: one(policyDocuments, {
    fields: [policyChunks.documentId],
    references: [policyDocuments.id],
  }),
}));

export const policyQueriesRelations = relations(policyQueries, ({ one }) => ({
  user: one(users, {
    fields: [policyQueries.userId],
    references: [users.id],
  }),
}));

export const tourCompletionsRelations = relations(tourCompletions, ({ one }) => ({
  user: one(users, {
    fields: [tourCompletions.userId],
    references: [users.id],
  }),
}));

/**
 * Addresses "Notify Public" (Tools menu) emails when an agenda is published:
 * newspapers and other outlets that want to know when it opens to the public.
 * They are not users and have no account; the only thing sent is a link to the
 * public agenda and the moment it opens.
 *
 * `email` is stored lower-cased and is unique, so the same outlet cannot be
 * listed twice. `name` is a label for the superuser's list ("Daily Herald"),
 * never used as the greeting.
 */
export const publicNoticeRecipients = pgTable(
  "public_notice_recipients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: varchar("email", { length: 320 }).notNull(),
    name: varchar("name", { length: 200 }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [unique("public_notice_recipients_email_unique").on(table.email)]
);

export const helpQuestionsRelations = relations(helpQuestions, ({ one }) => ({
  user: one(users, {
    fields: [helpQuestions.userId],
    references: [users.id],
  }),
}));

/**
 * Durable per-tenant counters for rate-limited, cost-bearing work.
 *
 * The in-memory limiters in `proxy.ts` and `login-rate-limit.ts` are correct
 * for what they are, but each serverless instance keeps its own map, so a
 * caller who lands on a cold instance starts from zero. That is tolerable for
 * generic request flooding and not tolerable for AI routes, where every call
 * spends real money with a provider.
 *
 * One row per (day, bucket), incremented with an atomic upsert, so concurrent
 * requests on different instances cannot both read-then-write past the cap.
 */
export const aiUsageCounters = pgTable(
  "ai_usage_counters",
  {
    /** UTC calendar day, "YYYY-MM-DD". Text rather than `date` so the value the
     *  application computes is the value stored, with no driver-side timezone
     *  interpretation in between. */
    day: varchar("day", { length: 10 }).notNull(),
    /** What is being counted, e.g. "ai" for all AI generation routes. */
    bucket: varchar("bucket", { length: 64 }).notNull(),
    count: integer("count").default(0).notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.day, table.bucket] }),
    index("ai_usage_counters_day_idx").on(table.day),
  ]
);

/**
 * Every email that reached the district's agenda intake address.
 *
 * Three jobs, and the first is the one that must not be got wrong:
 *
 *   1. **Idempotency.** An inbound-email provider retries a webhook whose
 *      endpoint timed out or 500'd, and it stores deliveries while an endpoint
 *      is down to replay later. Without a claim on the provider's message id
 *      before any work happens, one email becomes three identical agenda items
 *      and the superintendent's confirmation arrives three times. The unique
 *      index on `messageId` is what makes the claim atomic — a concurrent
 *      retry loses the insert rather than racing past a SELECT.
 *   2. **The audit trail.** A message that produced nothing is the interesting
 *      case, not the boring one: "I emailed it in and it never showed up" is
 *      answered by the rejected row and its reason, and nothing else in the
 *      system would have recorded that the message existed at all.
 *   3. **Provenance.** `agendaItemId` ties a draft item back to the message
 *      that asked for it.
 *
 * Deliberately does NOT store the email body. The provenance note on the item
 * carries the sender and the date, the item's own fields carry what was asked
 * for, and keeping a second copy of message text — which is exactly where a
 * student's name shows up when a superintendent emails one in — earns nothing
 * that the item itself does not already hold.
 */
export const agendaIntakeStatusEnum = pgEnum("agenda_intake_status", [
  "CREATED",
  "REJECTED",
  "FAILED",
]);

export const agendaIntakeMessages = pgTable(
  "agenda_intake_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** The provider's id for the delivery. The idempotency key — unique. */
    messageId: varchar("message_id", { length: 500 }).notNull(),
    /** Envelope sender, lowercased. Kept even when it matched no user: an
     *  unknown-sender row is how a district notices a stale address or an
     *  attempt to use the intake endpoint. */
    fromEmail: varchar("from_email", { length: 255 }).notNull(),
    subject: varchar("subject", { length: 500 }),
    status: agendaIntakeStatusEnum("status").notNull().default("FAILED"),
    /** Machine-readable reason, e.g. "unknown_sender" — see intake.ts. */
    reason: varchar("reason", { length: 64 }),
    /** Human-readable detail, shown to an admin reviewing intake history. */
    detail: text("detail"),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    meetingId: uuid("meeting_id").references(() => meetings.id, { onDelete: "set null" }),
    agendaItemId: uuid("agenda_item_id").references(() => agendaItems.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("agenda_intake_messages_message_id_idx").on(table.messageId),
    index("agenda_intake_messages_created_at_idx").on(table.createdAt),
  ]
);
