/**
 * Search index for the settings modal.
 *
 * The sidebar search box searches individual *settings*, not just the twelve
 * panel names — "podcast", "logo" and "who can see the archive" all have to
 * land somewhere useful, and only one of those is a page title.
 *
 * Each entry names the panel it lives on and, where the panel offers one, an
 * `anchor`: a string matched against `[data-setting="…"]`, `[data-tour="…"]`
 * or `#id` inside the rendered panel so the result can scroll the field into
 * view. Toggle rows get their anchor for free — `renderToolRow()` stamps
 * `data-setting={key}` on every row it renders — so a new capability toggle
 * only needs a line here.
 *
 * Visibility is deliberately NOT re-derived here. A result is shown when its
 * panel is shown, and `SettingsModal` already computes which panels a given
 * role/plan/deployment gets (`searchSettings` takes that set). Duplicating the
 * platform-admin / billing / multi-tenant rules would give the search its own
 * opinion about who may see what, and the two would drift.
 *
 * Client-safe: no server imports.
 */
import type { SettingsPanelId } from "@/lib/settings-modal-context";

export interface SettingsSearchEntry {
  /** Stable id, unique across the index. */
  id: string;
  /** What the panel itself calls this setting. */
  label: string;
  /** Panel to open. */
  panel: SettingsPanelId;
  /** Breadcrumb shown under the label in the results list. */
  section: string;
  /**
   * Element to scroll to inside the panel, matched against
   * `[data-setting]`, `[data-tour]` or `#id`. Omit for whole-page results.
   */
  anchor?: string;
  /** Extra words a district might search for. Never shown. */
  keywords?: string[];
}

/**
 * The index. Grouped by panel, in the order the panels appear in the nav, so a
 * diff that adds a setting to a page lands next to that page's other entries.
 */
export const SETTINGS_SEARCH_INDEX: SettingsSearchEntry[] = [
  /* ── Settings (meeting) ──────────────────────────────────────────── */
  {
    id: "district-name",
    label: "District Name",
    panel: "meeting",
    section: "Settings › Meeting Information",
    anchor: "settings-district-info",
    keywords: ["district", "school name", "header", "title", "pdf header", "letterhead"],
  },
  {
    id: "video-recording-link",
    label: "Video Recording Link",
    panel: "meeting",
    section: "Settings › Meeting Information",
    anchor: "videoRecordingLink",
    keywords: ["youtube", "vimeo", "video", "recording", "livestream", "drive folder"],
  },
  {
    id: "default-location",
    label: "Default Meeting Location",
    panel: "meeting",
    section: "Settings › Meeting Information",
    anchor: "settings-district-info",
    keywords: ["venue", "address", "board room", "boardroom", "where"],
  },
  {
    id: "default-time",
    label: "Default Meeting Time",
    panel: "meeting",
    section: "Settings › Meeting Information",
    anchor: "settings-district-info",
    keywords: ["start time", "hour", "7pm", "clock"],
  },
  {
    id: "public-visibility",
    label: "Public Agenda Visibility",
    panel: "meeting-tools",
    section: "Meeting Tools › Public Agenda Visibility",
    anchor: "settings-visibility",
    keywords: ["hide", "hidden", "public", "archive", "visitors", "unauthenticated", "hideFromPublic"],
  },
  {
    id: "public-view-delay",
    label: "Public Visibility Delay",
    panel: "meeting-tools",
    section: "Meeting Tools › Public Agenda Visibility",
    anchor: "settings-visibility",
    keywords: ["delay", "hours before", "staged release", "publicViewDelayHours"],
  },
  {
    id: "docaccess",
    label: "DocAccess accessible PDFs",
    panel: "meeting-tools",
    section: "Meeting Tools › Accessibility Vendors",
    anchor: "docAccessEnabled",
    keywords: ["docaccess", "accessibility", "accessible", "ada", "508", "screen reader", "pdf", "vendors"],
  },
  {
    id: "minutes-seed-from-agenda",
    label: "Minutes Capture and Draft Starting Text (Steps 1 & 2)",
    panel: "minutes-tools",
    section: "Minutes Tools › Defaults",
    anchor: "minutesSeedFromAgenda",
    keywords: ["minutes", "default text", "prefill", "description", "empty", "blank", "start fresh", "public description", "agenda text", "motion", "capture", "draft", "step 1", "step 2"],
  },
  {
    id: "minutes-export-style",
    label: "Export Minutes Format (Step 3)",
    panel: "minutes-tools",
    section: "Minutes Tools › Defaults",
    anchor: "minutesExportStyle",
    keywords: ["minutes", "export", "outline", "narrative", "indent", "numbering", "letters", "prefix", "docx", "word", "finalize", "format", "step 3"],
  },
  {
    id: "minutes-motion-style",
    label: "Export Minutes Motion Wording (Step 3)",
    panel: "minutes-tools",
    section: "Minutes Tools › Defaults",
    anchor: "minutesMotionStyle",
    keywords: ["minutes", "motion", "motions", "vote", "votes", "wording", "classic", "lines", "summary", "roll call", "ayes", "nays", "moved", "seconded", "tally", "export", "step 3"],
  },
  {
    id: "minutes-finish-in",
    label: "Export Minutes Location (Step 3)",
    panel: "minutes-tools",
    section: "Minutes Tools › Defaults",
    anchor: "minutesFinishIn",
    keywords: ["minutes", "finalize", "final", "google docs", "export", "document", "editor", "one-way", "draft", "location", "step 3"],
  },
  {
    id: "minutes-google-doc-target",
    label: "Google Docs Save Location",
    panel: "minutes-tools",
    section: "Minutes Tools › Defaults",
    anchor: "minutesGoogleDocTarget",
    keywords: ["minutes", "google docs", "google drive", "my drive", "folder", "save to", "export", "copy", "shared drive", "move", "location"],
  },
  {
    id: "minutes-header-size",
    label: "Minutes Header Text Size",
    panel: "minutes-tools",
    section: "Minutes Tools › Minutes Header",
    anchor: "minutesHeaderSize",
    keywords: ["minutes", "header", "letterhead", "title", "font", "font size", "text size", "size", "bigger", "smaller", "export"],
  },
  {
    id: "minutesSpeakers",
    label: "Speakers",
    panel: "minutes-tools",
    section: "Minutes Tools › Speakers",
    anchor: "minutesSpeakers",
    keywords: ["speakers", "replace with name", "placeholder", "board members", "minutes names"],
  },
  {
    id: "branding-logo",
    label: "Logo & Branding",
    panel: "meeting",
    section: "Settings › Branding",
    anchor: "settings-branding",
    keywords: ["logo", "brand", "image", "upload logo", "colors", "dark logo"],
  },
  {
    id: "drive-connection",
    label: "Google Drive Connection",
    panel: "meeting",
    section: "Settings › Files › Google Drive sync",
    anchor: "settings-google-drive",
    keywords: ["shared drive", "root folder", "connect drive", "disconnect drive", "driveRootFolderId"],
  },
  {
    id: "file-storage",
    label: "File Storage Location",
    panel: "meeting",
    section: "Settings › Files › Google Drive sync",
    anchor: "fileWritesTo",
    keywords: ["hosted storage", "move files", "migrate", "where files go", "attachments storage", "file uploads", "set up file storage", "neon api key"],
  },

  /* ── Meeting Tools ───────────────────────────────────────────────── */
  {
    id: "showMoveToReview",
    label: "Path to publish",
    panel: "meeting-tools",
    section: "Meeting Tools › Workflow",
    anchor: "showMoveToReview",
    keywords: ["review step", "board president early access", "draft", "publish", "workflow", "path"],
  },
  {
    id: "reviewPreviewAudience",
    label: "Who sees a meeting in Review",
    panel: "meeting-tools",
    section: "Meeting Tools › Workflow",
    anchor: "reviewPreviewAudience",
    keywords: [
      "review preview",
      "board president only",
      "all board members",
      "early access",
      "preview access",
      "who can see review",
    ],
  },
  {
    id: "showMotionTracking",
    label: "Paper Motion Tracking",
    panel: "meeting-tools",
    section: "Meeting Tools › Motions",
    anchor: "showMotionTracking",
    keywords: ["motions", "roll call", "votes", "second"],
  },
  {
    id: "votesLastEnabled",
    label: "One member always votes last",
    panel: "meeting-tools",
    section: "Meeting Tools › Motions",
    keywords: ["votes last", "board president", "motion table", "rotate", "calling order"],
  },
  {
    id: "driveUploadsEnabled",
    label: "Attachments",
    panel: "meeting",
    section: "Settings › Files",
    anchor: "driveUploadsEnabled",
    keywords: ["attachments", "upload", "file uploads", "links only", "records hold"],
  },
  {
    id: "magicLinkInvitesEnabled",
    label: "Magic-Link Email Logins",
    panel: "meeting",
    section: "Settings › Access",
    anchor: "magicLinkInvitesEnabled",
    keywords: ["invite", "email sign in", "passwordless", "login link", "magic-link invites"],
  },
  {
    id: "selfServiceMagicLinkEnabled",
    label: "Sign-In",
    panel: "meeting",
    section: "Settings › Access",
    anchor: "selfServiceMagicLinkEnabled",
    keywords: [
      "google only",
      "magic links",
      "login page",
      "email sign in",
      "self service",
      "self-service sign-in links",
      "request link",
      "passwordless",
    ],
  },
  {
    id: "magicLinkLifetimeHours",
    label: "Sign-in link lifetime",
    panel: "meeting",
    section: "Settings › Access",
    anchor: "magicLinkLifetimeHours",
    keywords: ["expiry", "expire", "link expires", "24 hours", "48", "72", "login link"],
  },

  /* ── AI Tools ────────────────────────────────────────────────────── */
  {
    id: "aiEnabled",
    label: "Artificial Intelligence (master switch)",
    panel: "ai-tools",
    section: "AI Tools › Artificial Intelligence",
    anchor: "aiEnabled",
    keywords: ["turn ai off", "disable ai", "master switch", "ai"],
  },
  {
    id: "helpAssistantEnabled",
    label: "Help Assistant",
    panel: "ai-tools",
    section: "AI Tools › Artificial Intelligence",
    anchor: "helpAssistantEnabled",
    keywords: ["help", "assistant", "chat", "support"],
  },
  {
    id: "attachmentAiConsentMode",
    label: "Files and Attachments",
    panel: "ai-tools",
    section: "AI Tools › Files and Attachments",
    anchor: "attachmentAiConsentMode",
    keywords: [
      "consent",
      "ask on every upload",
      "always send",
      "never send",
      "file contents",
      "attachment",
      "file description",
      "file name",
      "rename",
      "upload",
      "summary",
      "summarize",
    ],
  },
  {
    id: "aiFileDescriptionEnabled",
    label: "File short descriptions",
    panel: "ai-tools",
    section: "AI Tools › Files and Attachments",
    anchor: "aiFileDescriptionEnabled",
    keywords: ["file description", "describe", "attachment description"],
  },
  {
    id: "aiFileRenameEnabled",
    label: "File renaming",
    panel: "ai-tools",
    section: "AI Tools › Files and Attachments",
    anchor: "aiFileRenameEnabled",
    keywords: ["file name", "rename", "filename"],
  },
  {
    id: "aiAttachmentSummaryEnabled",
    label: "File long summaries",
    panel: "ai-tools",
    section: "AI Tools › Files and Attachments",
    anchor: "aiAttachmentSummaryEnabled",
    keywords: ["summary", "summarize", "attachment summary"],
  },
  {
    id: "showGenerateNarrative",
    label: "AI Minute Maker",
    panel: "minutes-tools",
    section: "Minutes Tools › AI Minutes",
    anchor: "showGenerateNarrative",
    keywords: ["minutes", "transcript", "audio", "narrative"],
  },
  {
    id: "minutesSegmentedEnabled",
    label: "AI Minute Maker — one or three versions per item",
    panel: "minutes-tools",
    section: "Minutes Tools › AI Minutes",
    anchor: "minutesSegmentedEnabled",
    keywords: ["minutes", "segmented", "beta", "length", "brief", "summary", "discussion", "versions"],
  },
  {
    id: "minutesNarrativeLength",
    label: "AI Minute Maker — Brief or Detailed length",
    panel: "minutes-tools",
    section: "Minutes Tools › AI Minutes",
    anchor: "minutesNarrativeLength",
    keywords: ["minutes", "length", "brief", "detailed", "summary", "narrative", "long"],
  },
  {
    id: "aiMinutesReviewEnabled",
    label: "AI Quality Minutes Review",
    panel: "minutes-tools",
    section: "Minutes Tools › AI Minutes",
    anchor: "aiMinutesReviewEnabled",
    keywords: ["minutes", "draft", "check the minutes", "votes", "accuracy", "quality", "human"],
  },
  {
    id: "aiMeetingFeedbackEnabled",
    label: "AI Quality Agenda Review",
    panel: "ai-tools",
    section: "AI Tools › Reviews",
    anchor: "aiMeetingFeedbackEnabled",
    keywords: ["feedback", "check the agenda", "quality"],
  },
  {
    id: "aiTargetedReviewEnabled",
    label: "Targeted Reviews (Beta)",
    panel: "ai-tools",
    section: "AI Tools › Reviews",
    anchor: "aiTargetedReviewEnabled",
    keywords: ["legal", "counsel", "compliance", "contract", "teacher contract", "learning", "curriculum", "board questions", "targeted", "beta"],
  },
  {
    id: "aiItemSummaryEnabled",
    label: "AI Summary Maker (Beta)",
    panel: "ai-tools",
    section: "AI Tools › Assistants",
    anchor: "aiItemSummaryEnabled",
    keywords: ["summary", "summarize", "item summaries", "beta"],
  },
  {
    id: "showSummary",
    label: "AI Summary Viewer (Beta)",
    panel: "ai-tools",
    section: "AI Tools › Assistants",
    anchor: "showSummary",
    keywords: ["summary page", "summary pdf", "beta"],
  },
  {
    id: "aiPodcastEnabled",
    label: "Podcast Briefing (Beta)",
    panel: "ai-tools",
    section: "AI Tools › Assistants",
    anchor: "aiPodcastEnabled",
    keywords: ["podcast", "audio", "listen", "beta"],
  },
  {
    id: "commandBarEnabled",
    label: "Do It For Me (Beta)",
    panel: "ai-tools",
    section: "AI Tools › Artificial Intelligence",
    anchor: "commandBarEnabled",
    keywords: ["command", "plain english", "beta", "testers"],
  },

  /* ── Templates ───────────────────────────────────────────────────── */
  {
    id: "templates-page",
    label: "Agenda Templates",
    panel: "templates",
    section: "Templates",
    keywords: ["template", "meeting type", "default sections", "standard agenda", "structure"],
  },

  /* ── Users ───────────────────────────────────────────────────────── */
  {
    id: "users-page",
    label: "Users & Roles",
    panel: "users",
    section: "Users",
    keywords: ["add user", "invite", "role", "permissions", "superuser", "admin", "board member", "reader", "remove user", "password"],
  },

  /* ── Plan & Billing ──────────────────────────────────────────────── */
  {
    id: "billing-page",
    label: "Plan & Billing",
    panel: "billing",
    section: "Plan & Billing",
    keywords: ["plan", "upgrade", "downgrade", "cancel", "invoice", "subscription", "price", "pro", "core", "portal", "add-on", "card", "payment"],
  },

  /* ── Districts (platform admin) ──────────────────────────────────── */
  {
    id: "districts-page",
    label: "Districts",
    panel: "districts",
    section: "Districts",
    keywords: ["tenant", "provision", "new district", "fleet"],
  },

  /* ── Help Insights ───────────────────────────────────────────────── */
  {
    id: "help-insights-page",
    label: "Help Insights",
    panel: "help-insights",
    section: "Help Insights",
    keywords: ["questions", "what users asked", "help topics"],
  },

  /* ── Library ─────────────────────────────────────────────────────── */
  {
    id: "policies-page",
    label: "Policy Library",
    panel: "policies",
    section: "Library",
    keywords: ["policy", "policies", "manual", "board policy", "upload manual", "index", "handbook", "contract"],
  },

  /* ── Google ──────────────────────────────────────────────────────── */
  {
    id: "google-oauth",
    label: "Google OAuth (Client ID & Secret)",
    panel: "google",
    section: "Google › Google OAuth",
    anchor: "settings-google-oauth",
    keywords: ["sign in with google", "client id", "client secret", "oauth", "login"],
  },
  {
    id: "google-service-account",
    label: "Service Account Key (JSON)",
    panel: "google",
    section: "Google › Google Drive & Picker",
    anchor: "settings-google-picker",
    keywords: ["service account", "credentials", "json key", "drive access"],
  },
  {
    id: "google-picker",
    label: "Picker API Key & App ID",
    panel: "google",
    section: "Google › Google Drive & Picker",
    anchor: "settings-google-picker",
    keywords: ["picker", "api key", "app id", "browse drive"],
  },
  {
    id: "google-root-folder",
    label: "Drive Root Folder",
    panel: "google",
    section: "Google › Drive Root Folder",
    keywords: ["root folder", "shared drive", "destination", "driveRootFolderId"],
  },

  /* ── AI Settings (platform admin) ────────────────────────────────── */
  {
    id: "ai-settings-page",
    label: "AI Provider & Models",
    panel: "ai",
    section: "AI Settings",
    keywords: ["model", "gateway", "api key", "provider", "aiModel", "transcription", "deepgram", "supadata", "ocr"],
  },

  /* ── AI Prompts ──────────────────────────────────────────────────── */
  {
    id: "prompts-page",
    label: "AI Prompts",
    panel: "prompts",
    section: "AI Prompts",
    anchor: "prompts-editor",
    keywords: ["prompt", "tone", "how ai writes", "instructions"],
  },
];

export interface SettingsSearchResult extends SettingsSearchEntry {
  score: number;
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Score one entry against one already-normalized token.
 *
 * Ranking is deliberately coarse — label beats keyword beats section — so that
 * "minutes" puts the minutes toggles above the AI page that merely mentions
 * them, without pretending to be a relevance engine.
 */
function scoreToken(entry: SettingsSearchEntry, token: string): number {
  const label = normalize(entry.label);
  if (label === token) return 100;
  if (label.startsWith(token)) return 80;
  if (label.includes(token)) return 60;
  if ((entry.keywords ?? []).some((k) => normalize(k).includes(token))) return 40;
  if (normalize(entry.section).includes(token)) return 20;
  if (normalize(entry.id).includes(token)) return 10;
  return 0;
}

/**
 * Search the index.
 *
 * `visiblePanels`, when given, drops results the caller's session cannot open —
 * the modal passes the same set it built the nav from.
 *
 * Every whitespace-separated token must match somewhere, so "ai podcast"
 * narrows rather than widens.
 */
export function searchSettings(
  query: string,
  options: { visiblePanels?: ReadonlySet<SettingsPanelId>; limit?: number } = {}
): SettingsSearchResult[] {
  const tokens = normalize(query).split(" ").filter(Boolean);
  if (tokens.length === 0) return [];

  const { visiblePanels, limit = 8 } = options;
  const results: SettingsSearchResult[] = [];

  for (const entry of SETTINGS_SEARCH_INDEX) {
    if (visiblePanels && !visiblePanels.has(entry.panel)) continue;
    let total = 0;
    let matchedAll = true;
    for (const token of tokens) {
      const score = scoreToken(entry, token);
      if (score === 0) {
        matchedAll = false;
        break;
      }
      total += score;
    }
    if (matchedAll) results.push({ ...entry, score: total });
  }

  results.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
  return results.slice(0, limit);
}
