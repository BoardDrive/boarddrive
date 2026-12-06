export type Role = "PLATFORM_ADMIN" | "SUPERUSER" | "ADMIN" | "STAFF" | "BOARD_PRESIDENT" | "BOARD_MEMBER" | "READER" | "PUBLIC";

export const MEETING_TYPES = [
  "REGULAR",
  "SPECIAL",
  "COMMITTEE",
  "COMMITTEE_OF_THE_WHOLE",
  "NOTICE_OF_QUORUM",
] as const;
export type MeetingType = (typeof MEETING_TYPES)[number];
export type MeetingStatus = "DRAFT" | "REVIEW" | "PUBLISHED" | "ARCHIVED";
export type ItemStatus = "DRAFT" | "READY_TO_PUBLISH";

export const RECOMMENDED_ACTION_TYPES = ["MOTION", "STATEMENT", "ROLL_CALL"] as const;
export type RecommendedActionType = (typeof RECOMMENDED_ACTION_TYPES)[number];

export type TenantStatus = "ACTIVE" | "SUSPENDED" | "TRIAL";
// Every plan gets its own tenant database and renders from the same route
// tree. What a plan unlocks is decided in exactly one place, PLANS_CLEARING in
// src/lib/features.ts.
//
// The CORE_* values are the add-on bundles: Core is the base plan, and the
// Public Portal and Pro add-ons are bought independently of each other, so a
// district on Core + Pro is CORE_PRO. LITE / DEFAULT / PRO are the retired
// ladder, no longer sold, still cleared as their bundle equivalents (CORE /
// CORE_PORTAL / CORE_PORTAL_PRO) for districts not yet moved. See
// docs/addon-pricing.md.
export type Plan =
  | "FREE"
  | "LITE"
  | "DEFAULT"
  | "PRO"
  | "ENTERPRISE"
  | "CORE"
  | "CORE_PORTAL"
  | "CORE_PRO"
  | "CORE_PORTAL_PRO";

/** The add-on bundles, base plan first. */
export const BUNDLE_PLANS = ["CORE", "CORE_PORTAL", "CORE_PRO", "CORE_PORTAL_PRO"] as const;

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role; // Per-tenant role (users.role in that tenant's own database)
  createdAt?: string;
  updatedAt?: string;
}

export interface Meeting {
  id: string;
  title: string;
  type: MeetingType;
  date: string;
  time: string;
  location: string;
  status: MeetingStatus;
  sections: Section[];
  aiSummaryVisibleToBoard?: boolean;
  podcastAudioDriveId?: string | null;
  podcastAudioVisibleToBoard?: boolean;
  phoneBriefingVisibleToBoard?: boolean;
  /** Committee meeting: motions and attendance are recorded in the notes. */
  motionsInNotes?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface Section {
  id: string;
  meetingId: string;
  title: string;
  description?: string | null;
  motion?: string | null;
  motionIsReady?: boolean;
  descriptionIsPrivate?: boolean;
  descriptionIsReady?: boolean;
  sortOrder: number;
  isPrivate: boolean;
  motionSortOrder?: number;
  /**
   * Minutes editor only: the agenda has a proposed motion here even though
   * `motion` was blanked because the district starts minutes empty
   * (minutesSeedFromAgenda off). Keeps the motion + vote controls on screen
   * without pre-filling their text. Unset everywhere else.
   */
  hasAgendaMotion?: boolean;
  items: AgendaItem[];
  createdAt?: string;
  updatedAt?: string;
}

export interface AgendaItem {
  id: string;
  sectionId: string;
  title: string;
  description: string;
  recommendedAction?: string;
  recommendedActionType?: RecommendedActionType;
  /** Minutes editor only — see `Section.hasAgendaMotion`. */
  hasAgendaMotion?: boolean;
  sortOrder: number;
  status: ItemStatus;
  isPrivate: boolean;
  createdBy: string | null;
  attachments: Attachment[];
  /** The hand-typed Private note. */
  aiSummary?: string | null;
  aiSummaryAt?: string | null;
  /** The AI-generated board summary Summary Maker writes and the Board
   *  Summary PDF renders. Absent from the agenda viewer's payload — its
   *  projection in queries.ts is an allowlist and does not name it. */
  itemSummary?: string | null;
  itemSummaryAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface Attachment {
  id: string;
  agendaItemId: string;
  fileName: string;
  description?: string;
  driveFileId: string | null;
  storageKey?: string | null;
  storageProvider?: string | null;
  mimeType: string;
  fileSize: number;
  sortOrder: number;
  isPrivate: boolean;
  url?: string;
  htmlContent?: string | null;
  aiSummary?: string | null;
  aiSummaryAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

// MIME marker used to discriminate "HTML paste" attachments from regular
// `text/html` link attachments. Pastes are stored inline in
// `attachments.htmlContent` and rendered in a sandboxed iframe.
export const HTML_PASTE_MIME = "text/html-snippet";

export type MinuteStatus = "DRAFT" | "APPROVED";

export type SummaryVersion = "PUBLIC" | "BOARD";

export interface DefaultItem {
  title: string;
  description: string;
  recommendedAction: string;
  isPrivate?: boolean;
}

export interface DefaultSection {
  title: string;
  description?: string;
  motion?: string;
  isPrivate?: boolean;
  items: DefaultItem[];
}

/**
 * Parses defaultSections from the JSON string stored in settings.
 * Handles both the old format (string[]) and the new format (DefaultSection[]).
 */
export function parseDefaultSections(json: string | undefined): DefaultSection[] {
  try {
    const parsed = JSON.parse(json || "[]");
    if (!Array.isArray(parsed)) return [];
    if (parsed.length === 0) return [];
    // Old format: string[]
    if (typeof parsed[0] === "string") {
      return parsed.map((title: string) => ({ title, items: [] }));
    }
    // New format: DefaultSection[]
    return parsed;
  } catch {
    return [];
  }
}

export type MeetingTemplates = Partial<Record<MeetingType, DefaultSection[]>>;

/**
 * Parses the `meetingTemplates` setting: a JSON object keyed by MeetingType
 * with DefaultSection[] values. Missing or null entries mean that meeting type
 * inherits the `defaultSections` template.
 */
export function parseMeetingTemplates(json: string | undefined): MeetingTemplates {
  try {
    const parsed = JSON.parse(json || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: MeetingTemplates = {};
    for (const type of ["REGULAR", "SPECIAL", "COMMITTEE", "COMMITTEE_OF_THE_WHOLE", "NOTICE_OF_QUORUM"] as const) {
      const value = parsed[type];
      if (Array.isArray(value)) result[type] = value;
    }
    return result;
  } catch {
    return {};
  }
}

// ── Templates (reusable agenda blueprints) ───────────────────────────

export interface Template {
  id: string;
  name: string;
  meetingType: MeetingType | null;
  isDefault: boolean;
  sortOrder: number;
  sections: TemplateSection[];
  createdAt?: string;
  updatedAt?: string;
}

export interface TemplateSection {
  id: string;
  templateId: string;
  title: string;
  description?: string | null;
  motion?: string | null;
  sortOrder: number;
  isPrivate: boolean;
  items: TemplateItem[];
}

export interface TemplateItem {
  id: string;
  sectionId: string;
  title: string;
  description: string;
  recommendedAction: string;
  recommendedActionType: RecommendedActionType;
  sortOrder: number;
  isPrivate: boolean;
}

// Payload sent by the templates editor when saving a template. Sections and
// items are diffed by id on the server: rows present become updates, rows
// absent become deletes, rows without an id become inserts.
export interface TemplateUpdate {
  name?: string;
  meetingType?: MeetingType | null;
  isDefault?: boolean;
  sortOrder?: number;
  sections?: TemplateSectionInput[];
}

export interface TemplateSectionInput {
  id?: string;
  title: string;
  description?: string;
  motion?: string;
  sortOrder: number;
  isPrivate: boolean;
  items: TemplateItemInput[];
}

export interface TemplateItemInput {
  id?: string;
  title: string;
  description: string;
  recommendedAction: string;
  recommendedActionType?: RecommendedActionType;
  sortOrder: number;
  isPrivate: boolean;
}

export interface CreateTemplateInput {
  name: string;
  meetingType?: MeetingType | null;
  isDefault?: boolean;
  sourceTemplateId?: string;  // when set, copy sections/items from this template
}

// API response wrappers
export interface ApiResponse<T> {
  data: T;
}

export interface PromptWithValue {
  key: string;
  label: string;
  description: string;
  defaultValue: string;
  currentValue: string;
  isOverridden: boolean;
  enabled?: boolean;
}

// For creating/updating (omit server-generated fields)
export type CreateMeeting = Omit<Meeting, "id" | "sections" | "createdAt" | "updatedAt">;
export type UpdateMeeting = Partial<CreateMeeting>;

export type CreateSection = Omit<Section, "id" | "items" | "createdAt" | "updatedAt">;
export type UpdateSection = Partial<Omit<CreateSection, "meetingId">>;

export type CreateAgendaItem = Omit<AgendaItem, "id" | "attachments" | "createdAt" | "updatedAt">;
export type UpdateAgendaItem = Partial<Omit<CreateAgendaItem, "sectionId">> & { sectionId?: string };

// isPrivate is optional on create — the server falls back to the parent
// section's privacy when it's omitted, so attachments in private sections
// stay private by default.
export type CreateAttachment = Omit<Attachment, "id" | "createdAt" | "updatedAt" | "isPrivate"> & { isPrivate?: boolean };
export type UpdateAttachment = Partial<Omit<CreateAttachment, "agendaItemId">>;
