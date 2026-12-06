/**
 * Settings retrieval — split into two surfaces by database:
 *
 *   getPlatformSetting(key)            — control DB `platform_settings` (then env)
 *   getTenantSetting(key, tenantId)    — that tenant's own `settings` table (then env)
 *
 * The two live in physically separate databases: platform settings in the
 * control DB, tenant settings inside each tenant's database. The bug class
 * "platform key shadowed by a tenant row" is structurally impossible — there
 * is no list of "platform-only keys" anywhere in the code.
 *
 * Caching: Settings are cached in-memory with a short TTL (default 60s).
 * Call clearSettingsCache() to force an immediate refresh.
 */
import { VIEWER_FONT_SETTING_KEY, VIEWER_FONTS, isViewerFontId } from "@/lib/viewer-font";
import { getControlDb } from "./db/control";
import { getTenantDb } from "./db/tenant-db";
import { settings } from "./db/schema";
import { platformSettings } from "./db/control-schema";
import { inArray } from "drizzle-orm";
import { SETTINGS_CACHE_TTL_MS } from "@/lib/constants";
import { TIME_ZONE_SETTING_KEY, isValidTimeZone } from "@/lib/time-zones";
import { invalidAllowlistEntries } from "./feature-allowlist";
import { DOCACCESS_SETTING_KEY } from "@/lib/docaccess";
import { PUBLIC_ARCHIVE_MODE_KEY, PUBLIC_ARCHIVE_MODES, isPublicArchiveMode } from "@/lib/public-archive";
import { MAX_PUBLIC_VIEW_DELAY_DAYS, isValidDelayHours } from "@/lib/public-visibility";
import { VOTES_LAST_NONE, VOTES_LAST_SETTING_KEY } from "@/lib/motion-star";
import { DEFAULT_MOTION_STYLE, MOTION_STYLES, isMotionStyle, type MotionStyle } from "@/lib/minutes-sentence";
import {
  MINUTES_FINISH_IN_SETTING_KEY,
  isMinutesFinishIn,
  type MinutesFinishIn,
} from "@/lib/minutes/finish-in";
import {
  MINUTES_GOOGLE_DOC_TARGET_SETTING_KEY,
  MINUTES_GOOGLE_DOC_TARGETS,
  isMinutesGoogleDocTarget,
} from "@/lib/minutes/google-doc-target";
import {
  MINUTES_HEADER_IMAGE_MAX_CHARS,
  MINUTES_HEADER_IMAGE_SETTING_KEY,
  MINUTES_HEADER_LAYOUTS,
  MINUTES_HEADER_LAYOUT_SETTING_KEY,
  MINUTES_HEADER_SIZE_SETTING_KEY,
  isMinutesHeaderImage,
  isMinutesHeaderLayout,
} from "@/lib/minutes/header-image";
import { MINUTES_SIZES, isMinutesSize } from "@/lib/minutes/text-sizes";
import {
  MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY,
  MINUTES_SPEAKERS_SETTING_KEY,
  validateSpeakersSetting,
} from "@/lib/minutes-speakers";
import {
  MINUTES_NARRATIVE_LENGTH_SETTING_KEY,
  MINUTES_NARRATIVE_LENGTHS,
  isMinutesNarrativeLength,
} from "@/lib/minutes-narrative-length";
import {
  REVIEW_PREVIEW_AUDIENCES,
  REVIEW_PREVIEW_SETTING_KEY,
} from "@/lib/review-preview";
import {
  MAGIC_LINK_LIFETIME_SETTING_KEY,
  MAGIC_LINK_LIFETIME_CHOICES,
  isMagicLinkLifetimeHours,
} from "./magic-link-lifetime";

// Map from setting key -> environment variable name (used as the final
// fallback when neither table has a row).
const ENV_FALLBACKS: Record<string, string> = {
  googleClientId: "GOOGLE_CLIENT_ID",
  googleClientSecret: "GOOGLE_CLIENT_SECRET",
  googleServiceAccountKey: "GOOGLE_SERVICE_ACCOUNT_KEY",
  googlePickerApiKey: "NEXT_PUBLIC_GOOGLE_PICKER_API_KEY",
  googleAppId: "NEXT_PUBLIC_GOOGLE_APP_ID",
  // driveRootFolderId deliberately has NO env fallback. It is the one key here
  // that names a place data gets written rather than a credential, and a
  // fallback made it unclearable: `blank()` treats a cleared row as unset, so
  // emptying the field in Settings looked like it worked while every Drive
  // write kept going to GOOGLE_DRIVE_FOLDER_ID. It also pooled every
  // unconfigured district into one folder in multi-tenant deployments, which
  // used to need a special case right here. A district's root folder is chosen
  // in Settings (or the setup wizard) and stored per tenant — nowhere else.
  gcpProjectId: "GCP_PROJECT_ID",
  gcpLocation: "GCP_LOCATION",
  ocrEnabled: "OCR_ENABLED",
  documentAiProcessorId: "DOCUMENT_AI_PROCESSOR_ID",
  documentAiLocation: "DOCUMENT_AI_LOCATION",
  freeTenantLimit: "FREE_TENANT_LIMIT",
  signupContactEmail: "SIGNUP_CONTACT_EMAIL",
  emailProvider: "EMAIL_PROVIDER",
  resendApiKey: "RESEND_API_KEY",
  cloudflareAccountId: "CLOUDFLARE_ACCOUNT_ID",
  cloudflareEmailApiToken: "CLOUDFLARE_EMAIL_API_TOKEN",
  // Own-mail-server sending (src/lib/email/smtp.ts), mostly for self-hosted
  // installs that configure everything through env.
  smtpHost: "SMTP_HOST",
  smtpPort: "SMTP_PORT",
  smtpSecurity: "SMTP_SECURITY",
  smtpUser: "SMTP_USER",
  smtpPassword: "SMTP_PASSWORD",
  // Inbound: the domain whose MX records point at the mail provider, and the
  // signing secret it stamps webhook deliveries with. Platform-level because
  // one receiving domain and one webhook endpoint serve the whole fleet — the
  // tenant is carried in the address (src/lib/agenda-intake/address.ts).
  agendaEmailDomain: "AGENDA_EMAIL_DOMAIN",
  agendaEmailWebhookSecret: "AGENDA_EMAIL_WEBHOOK_SECRET",
  emailFrom: "EMAIL_FROM",
  boardMinutesUrl: "BOARD_MINUTES_URL",
  workerUrl: "WORKER_URL",
  workerSecret: "WORKER_SECRET",
  aiProvider: "AI_PROVIDER",
  aiApiKey: "AI_API_KEY",
  aiModel: "AI_MODEL",
  aiModelLite: "AI_MODEL_LITE",
  aiModelDecision: "AI_MODEL_DECISION",
  aiGatewayApiKey: "AI_GATEWAY_API_KEY",
  // "true": call the AI Gateway with this Vercel deployment's own OIDC token
  // when no key is set (src/lib/ai-credentials.ts).
  aiGatewayUseOidc: "AI_GATEWAY_USE_OIDC",
  // Phone briefings (src/ee/voice).
  aiModelVoice: "AI_MODEL_VOICE",
  aiModelTts: "AI_MODEL_TTS",
  aiVoiceName: "AI_VOICE_NAME",
  twilioAccountSid: "TWILIO_ACCOUNT_SID",
  twilioAuthToken: "TWILIO_AUTH_TOKEN",
  twilioFromNumber: "TWILIO_FROM_NUMBER",
  voiceBridgeUrl: "VOICE_BRIDGE_URL",
  voiceBridgeSecret: "VOICE_BRIDGE_SECRET",
  // Feature-request calls (src/ee/voice/feature-request.ts): "true" offers
  // them to every district's superusers.
  featureRequestCallsEnabled: "FEATURE_REQUEST_CALLS_ENABLED",
  // MCP connector (services/mcp-server). Deployment-wide: on or off for every
  // district this deployment serves.
  mcpServerEnabled: "MCP_SERVER_ENABLED",
  mcpServerUrl: "MCP_SERVER_URL",
  mcpServerSecret: "MCP_SERVER_SECRET",
  mcpOAuthRedirectHosts: "MCP_OAUTH_REDIRECT_HOSTS",
  // Platform review tool (src/lib/review): a fine-grained GitHub token with
  // Contents: read on the one repository, and that repository as owner/name.
  reviewGithubToken: "REVIEW_GITHUB_TOKEN",
  reviewGithubRepo: "REVIEW_GITHUB_REPO",
  // "true" turns the tool on for this deployment's platform admins. It runs on
  // the standard model (`aiModel`).
  reviewToolEnabled: "REVIEW_TOOL_ENABLED",
  supadataApiKey: "SUPADATA_API_KEY",
  deepgramApiKey: "DEEPGRAM_API_KEY",
  audioSttProvider: "AUDIO_STT_PROVIDER",
  audioSttModel: "AUDIO_STT_MODEL",
  minutesWorkflowSecret: "MINUTES_WORKFLOW_SECRET",
  aiDailyRequestLimit: "AI_DAILY_REQUEST_LIMIT",
  stripeSecretKey: "STRIPE_SECRET_KEY",
  stripeWebhookSecret: "STRIPE_WEBHOOK_SECRET",
  neonApiKey: "NEON_API_KEY",
  neonProjectId: "NEON_PROJECT_ID",
  neonOrgId: "NEON_ORG_ID",
  // Help-video gift cards (src/lib/help/rewards.ts).
  tremendousApiKey: "TREMENDOUS_API_KEY",
  tremendousFundingSourceId: "TREMENDOUS_FUNDING_SOURCE_ID",
  tremendousCampaignId: "TREMENDOUS_CAMPAIGN_ID",
};

// Keys a tenant SUPERUSER may write through the generic PUT /api/settings.
// This is an explicit allowlist (not "anything goes") so a tenant admin can't
// stuff arbitrary keys into their settings table. Platform-level secrets
// (OAuth client, AI provider creds, etc.) are deliberately absent — they live
// in the control DB and are written only via /api/platform/settings.
//
// NOTE: driveRootFolderId is writable here (the Google settings page persists a
// manually-pasted folder ID through this route), but the route additionally
// format-validates it AND resolves the folder under this district's own Drive
// credential before saving, rejecting anything that credential cannot see (see
// PUT /api/settings). The preferred path is still the folder picker, which
// creates the folder and auto-shares it in one step.
//
// The pasted-ID cross-tenant vector this note used to describe is closed for a
// district on its own service account: that credential is only ever a member of
// that district's Shared Drive, so an ID naming another district's folder no
// longer resolves. For a district still on the shared platform account,
// `driveClaims` remains the thing standing in for that boundary.
//
// EVERY key in the capability registry (src/lib/features.ts) belongs in this
// list. The Settings page saves all of its fields in one batch, so a registry
// key missing here does not fail its own toggle — it 400s the entire batch, and
// the district cannot save anything on that page at all. `aiConsentActionEnabled`
// shipped missing and did exactly that. src/lib/features.test.ts asserts the two
// lists agree; add new registry keys in both places.
export const TENANT_WRITABLE_SETTING_KEYS: ReadonlySet<string> = new Set([
  "districtName",
  "defaultLocation",
  "defaultMeetingTime",
  TIME_ZONE_SETTING_KEY,
  "driveRootFolderId",
  "brandLogo",
  "brandDark",
  "brandAccent",
  // Typeface of the immersive agenda column — see src/lib/viewer-font.ts.
  VIEWER_FONT_SETTING_KEY,
  // How much of the archive anonymous visitors see: hidden / pdf / full. See
  // src/lib/public-archive.ts. `hideFromPublic` is its predecessor, still
  // written alongside it so older deployments sharing this database agree.
  PUBLIC_ARCHIVE_MODE_KEY,
  "hideFromPublic",
  "publicViewDelayHours",
  // DocAccess accessible PDF viewer on the public agenda. An integration
  // switch, not a capability: nothing plan-gated, no route behind it. See
  // src/lib/docaccess.ts.
  DOCACCESS_SETTING_KEY,
  // Whether an untouched minutes field starts from the agenda's public
  // description ("true") or empty ("false", the default). See
  // getMinutesSeedFromAgenda.
  "minutesSeedFromAgenda",
  // How the minutes document lays out section and item titles — "outline" or
  // "narrative". See getMinutesExportStyle.
  "minutesExportStyle",
  // How a motion and its vote read in the minutes — "lines" (the default),
  // "classic", "summary" or "rollcall". See getMinutesMotionStyle.
  "minutesMotionStyle",
  // Where a finished draft goes — "google" (Open in Google Docs, the default)
  // or "app" (Finalize into one document edited here). See getMinutesFinishIn.
  MINUTES_FINISH_IN_SETTING_KEY,
  // Where a minutes export to Google lands by default — "meeting-folder" (the
  // meeting's folder in the district's Shared Drive, the default) or
  // "my-drive" (a folder the person picks in their own Drive). Each export can
  // change it. See src/lib/minutes/google-doc-target.ts.
  MINUTES_GOOGLE_DOC_TARGET_SETTING_KEY,
  // The minutes letterhead's own image (inline data URL, capped), where it
  // sits, and its title size. Unset, the minutes use the district logo at
  // 15pt. See minutes/header-image.ts.
  MINUTES_HEADER_IMAGE_SETTING_KEY,
  MINUTES_HEADER_LAYOUT_SETTING_KEY,
  MINUTES_HEADER_SIZE_SETTING_KEY,
  // YouTube/Vimeo/Drive-folder link to the district's video recordings.
  // Freeform: shown as a link on Settings and in the AI Minute Maker modal.
  "videoRecordingLink",
  "showMoveToReview",
  "showGenerateNarrative",
  "showMotionTracking",
  "showSummary",
  // Capability-registry keys with no previous toggle (see src/lib/features.ts).
  // Pro-only ones are additionally rejected for DEFAULT tenants by the PUT
  // handler via isFeatureWritable().
  "libraryEnabled",
  "aiTargetedReviewEnabled",
  "driveUploadsEnabled",
  "commandBarEnabled",
  // Optional per-user narrowing for the beta above — see feature-allowlist.ts.
  // Not a capability (it holds addresses, not a boolean), so it lives here
  // rather than in the features registry.
  "commandBarEmails",
  "minutesSegmentedEnabled",
  "minutesYoutubePlaybackEnabled",
  // Brief or Detailed for the one-version Minute Maker run. Not a capability
  // (it picks a length, not on/off). See src/lib/minutes-narrative-length.ts.
  MINUTES_NARRATIVE_LENGTH_SETTING_KEY,
  "magicLinkInvitesEnabled",
  "selfServiceMagicLinkEnabled",
  // How long an admin-sent sign-in link stays valid (24/48/72). Not a
  // capability — it holds a duration, not a boolean — so it lives here rather
  // than in the features registry. See src/lib/magic-link-lifetime.ts.
  MAGIC_LINK_LIFETIME_SETTING_KEY,
  // Master switch (unset = ON — see src/lib/ai-settings.ts) and the
  // per-district answer to "who decides if an attachment goes to AI".
  "aiEnabled",
  "attachmentAiConsentMode",
  "aiFileDescriptionEnabled",
  "aiFileRenameEnabled",
  "attachmentPrivacyCheckEnabled",
  "aiAttachmentSummaryEnabled",
  "aiItemSummaryEnabled",
  "aiMeetingFeedbackEnabled",
  "aiMinutesReviewEnabled",
  "aiPodcastEnabled",
  "aiPhoneBriefingEnabled",
  // Who may request a phone briefing — same allowlist shape as the betas
  // above, except the call route enforces it too, because every call is paid
  // audio. See src/lib/feature-allowlist.ts.
  "aiPhoneBriefingEmails",
  "aiDocumentChatEnabled",
  // Who sees "Ask this document" in the file viewer. Blank = everyone the
  // feature's roles admit; the ask route enforces it too.
  "aiDocumentChatEmails",
  "helpAssistantEnabled",
  "agendaEmailEnabled",
  // The section an emailed item lands in when the sender named none, by title.
  // Holds a section title rather than an id: sections are per-meeting rows, so
  // an id would go stale the moment the meeting it belonged to was archived.
  "agendaEmailInboxSection",
  // Board member who votes last on every motion table — shared by the motion
  // tracking PDF and Minutes Mode so both exclude the same person from the ★
  // rotation. Set in Settings → Meeting.
  VOTES_LAST_SETTING_KEY,
  // Who sees a meeting while it is in REVIEW: the board president alone, or
  // every board member. Not a capability (it picks between two audiences, not
  // on/off), so it lives here rather than in the features registry — same
  // shape as attachmentAiConsentMode. Set in Settings → Meeting Tools.
  REVIEW_PREVIEW_SETTING_KEY,
  // The minutes editor's "Replace with name" list and the phrases it
  // underlines as likely stand-ins for a speaker. JSON, not capabilities — see
  // src/lib/minutes-speakers.ts. Set in Settings → Meeting.
  MINUTES_SPEAKERS_SETTING_KEY,
  MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY,
]);

// Google Drive file/folder IDs: URL-safe base64-ish, comfortably 10+ chars.
const DRIVE_FOLDER_ID_RE = /^[A-Za-z0-9_-]{10,}$/;

// users.id is a uuid; the votes-last setting stores one (or the "NONE" sentinel).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validate a value destined for a tenant settings key. Returns an error string
 * if the value is rejected, or null if it's acceptable. Keeps the route handler
 * declarative and keeps per-key rules in one place.
 */
export function validateTenantSettingValue(
  key: string,
  value: string
): string | null {
  if (key === "driveRootFolderId" && value !== "" && !DRIVE_FOLDER_ID_RE.test(value)) {
    return "driveRootFolderId must be a valid Google Drive folder ID";
  }
  // Empty is allowed and means "use the default" — clearing the field must not
  // be a validation error, the way it is not for any other optional setting.
  if (key === TIME_ZONE_SETTING_KEY && value !== "" && !isValidTimeZone(value)) {
    return `${TIME_ZONE_SETTING_KEY} must be an IANA time zone name, e.g. America/Chicago`;
  }
  if (
    key === VOTES_LAST_SETTING_KEY &&
    value !== "" &&
    value !== VOTES_LAST_NONE &&
    !UUID_RE.test(value)
  ) {
    return `${VOTES_LAST_SETTING_KEY} must be a board member id or "${VOTES_LAST_NONE}"`;
  }
  // A section TITLE, matched by `matchSection`. Bounded to the column's own
  // varchar(500) so a paste accident cannot store something no section could
  // ever match anyway.
  if (key === "agendaEmailInboxSection" && value.length > 500) {
    return "agendaEmailInboxSection must be a section title (500 characters or fewer)";
  }
  if (
    key === "publicViewDelayHours" &&
    value !== "" &&
    !(/^\d+$/.test(value) && isValidDelayHours(Number(value)))
  ) {
    return `publicViewDelayHours must be a whole number of days, 0 to ${MAX_PUBLIC_VIEW_DELAY_DAYS}, in hours (e.g. 168 for 7 days)`;
  }
  if (key === PUBLIC_ARCHIVE_MODE_KEY && value !== "" && !isPublicArchiveMode(value)) {
    return `${PUBLIC_ARCHIVE_MODE_KEY} must be one of ${PUBLIC_ARCHIVE_MODES.join(", ")}`;
  }
  if (key === "hideFromPublic" && value !== "" && value !== "true" && value !== "false") {
    return `hideFromPublic must be "true" or "false"`;
  }
  if (key === DOCACCESS_SETTING_KEY && value !== "" && value !== "true" && value !== "false") {
    return `${DOCACCESS_SETTING_KEY} must be "true" or "false"`;
  }
  if (key === VIEWER_FONT_SETTING_KEY && value !== "" && !isViewerFontId(value)) {
    return `${VIEWER_FONT_SETTING_KEY} must be one of ${VIEWER_FONTS.map((f) => f.id).join(", ")}`;
  }
  if (key === MAGIC_LINK_LIFETIME_SETTING_KEY && value !== "") {
    const hours = Number(value.trim());
    if (!Number.isFinite(hours) || !isMagicLinkLifetimeHours(hours)) {
      return `${MAGIC_LINK_LIFETIME_SETTING_KEY} must be one of ${MAGIC_LINK_LIFETIME_CHOICES.join(", ")}`;
    }
  }
  if (
    key === REVIEW_PREVIEW_SETTING_KEY &&
    !(REVIEW_PREVIEW_AUDIENCES as readonly string[]).includes(value)
  ) {
    return `${REVIEW_PREVIEW_SETTING_KEY} must be one of ${REVIEW_PREVIEW_AUDIENCES.join(", ")}`;
  }
  if (key === MINUTES_SPEAKERS_SETTING_KEY || key === MINUTES_PLACEHOLDER_PHRASES_SETTING_KEY) {
    const error = validateSpeakersSetting(key, value);
    if (error) return error;
  }
  if (key === MINUTES_NARRATIVE_LENGTH_SETTING_KEY && !isMinutesNarrativeLength(value)) {
    return `${MINUTES_NARRATIVE_LENGTH_SETTING_KEY} must be one of ${MINUTES_NARRATIVE_LENGTHS.join(", ")}`;
  }
  if (key === "minutesSeedFromAgenda" && value !== "true" && value !== "false") {
    return "minutesSeedFromAgenda must be true or false";
  }
  if (key === "minutesExportStyle" && value !== "outline" && value !== "narrative") {
    return "minutesExportStyle must be outline or narrative";
  }
  if (key === "minutesMotionStyle" && !isMotionStyle(value)) {
    return `minutesMotionStyle must be one of ${MOTION_STYLES.join(", ")}`;
  }
  if (key === MINUTES_FINISH_IN_SETTING_KEY && !isMinutesFinishIn(value)) {
    return `${MINUTES_FINISH_IN_SETTING_KEY} must be google or app`;
  }
  if (key === MINUTES_GOOGLE_DOC_TARGET_SETTING_KEY && !isMinutesGoogleDocTarget(value)) {
    return `${MINUTES_GOOGLE_DOC_TARGET_SETTING_KEY} must be one of ${MINUTES_GOOGLE_DOC_TARGETS.join(", ")}`;
  }
  if (key === MINUTES_HEADER_IMAGE_SETTING_KEY && value !== "" && !isMinutesHeaderImage(value)) {
    return `${MINUTES_HEADER_IMAGE_SETTING_KEY} must be a PNG or JPEG image of ${Math.round(MINUTES_HEADER_IMAGE_MAX_CHARS / 1000)} KB or less`;
  }
  if (key === MINUTES_HEADER_LAYOUT_SETTING_KEY && value !== "" && !isMinutesHeaderLayout(value)) {
    return `${MINUTES_HEADER_LAYOUT_SETTING_KEY} must be one of ${MINUTES_HEADER_LAYOUTS.join(", ")}`;
  }
  if (key === MINUTES_HEADER_SIZE_SETTING_KEY && value !== "" && !isMinutesSize(Number(value))) {
    return `${MINUTES_HEADER_SIZE_SETTING_KEY} must be one of ${MINUTES_SIZES.join(", ")}`;
  }
  if (key === "videoRecordingLink" && value !== "") {
    // Shown as a link on the public archive, so http(s) only — `javascript:` parses as a URL.
    let protocol: string;
    try {
      protocol = new URL(value).protocol;
    } catch {
      return "videoRecordingLink must be a valid URL";
    }
    if (protocol !== "https:" && protocol !== "http:") {
      return "videoRecordingLink must be an http(s) URL";
    }
  }
  if (
    (key === "commandBarEmails" ||
      key === "aiPhoneBriefingEmails" ||
      key === "aiDocumentChatEmails") &&
    value !== ""
  ) {
    const bad = invalidAllowlistEntries(value);
    if (bad.length > 0) {
      return `Not a valid email address: ${bad.join(", ")}`;
    }
  }
  return null;
}

interface CacheEntry {
  value: string | null;
  expiresAt: number;
}

const platformCache = new Map<string, CacheEntry>();
const tenantCache = new Map<string, CacheEntry>();
const TTL_MS = SETTINGS_CACHE_TTL_MS;

/**
 * The cache's clock. performance.now(), not clock(): the NextAuth config
 * factory reads platform settings before auth() touches request headers, so
 * with Cache Components this code runs inside a page's prerender, where
 * clock() is refused as an unstable value. A TTL only needs elapsed time,
 * and a monotonic clock is also immune to wall-clock jumps.
 */
const clock = () => performance.now();

export function clearSettingsCache(): void {
  platformCache.clear();
  tenantCache.clear();
}

/**
 * Drop this instance's cached settings for one district, so the next reads go
 * to its database. For a page that must show a save the moment it lands: the
 * save's `clearSettingsCache()` runs on whichever instance took the PUT, which
 * need not be the one rendering the page.
 */
export function forgetTenantSettings(tenantId: string): void {
  const prefix = `${tenantId}:`;
  for (const key of tenantCache.keys()) {
    if (key.startsWith(prefix)) tenantCache.delete(key);
  }
}

// Treat empty string as "unset" so a row saved as "" (e.g. from a form
// submitting untouched blank fields) doesn't shadow a valid env fallback.
const blank = (v: string | null | undefined) => v === null || v === undefined || v === "";

/**
 * Platform settings whose value comes from an environment variable because
 * nothing is saved for them: key → { envVar, value }. For the settings pages,
 * which read the table and would otherwise show an env-configured setting as
 * blank or off. `savedKeys` are the keys with a non-blank saved value, which
 * win over the environment and are left out.
 */
export function platformEnvSources(
  savedKeys: ReadonlySet<string>
): Record<string, { envVar: string; value: string }> {
  const out: Record<string, { envVar: string; value: string }> = {};
  for (const [key, envVar] of Object.entries(ENV_FALLBACKS)) {
    const value = process.env[envVar];
    if (!blank(value) && !savedKeys.has(key)) out[key] = { envVar, value: value as string };
  }
  return out;
}

function envFallback(key: string): string | null {
  const envVar = ENV_FALLBACKS[key];
  return envVar ? (process.env[envVar] ?? null) : null;
}

/**
 * Read a platform-level setting (e.g. OAuth client, AI provider creds).
 * Falls back to the corresponding env var if no DB row exists.
 */
export async function getPlatformSetting(key: string): Promise<string | null> {
  return (await getPlatformSettings([key]))[key];
}

/**
 * Read several platform settings in ONE query.
 *
 * Prefer this wherever a caller needs more than one key. `getPlatformSetting`
 * awaited in sequence is one control-DB round trip per key, and the round trip
 * — not the query — is what costs: the NextAuth config factory reads the
 * Google client and every email key (EMAIL_SETTING_KEYS) and runs on EVERY
 * `auth()` call, so on a cold cache it used to put serial Neon round trips
 * in front of the proxy, the root layout, and every `getAuthUser()`. Batched,
 * that is one.
 *
 * Cache semantics are unchanged: same 60s TTL, same env fallback, same
 * `clearSettingsCache()`. Keys with no row are cached as their env fallback
 * (or null) so a miss doesn't re-query for the rest of the window.
 */
export async function getPlatformSettings(
  keys: string[]
): Promise<Record<string, string | null>> {
  const now = clock();
  const out: Record<string, string | null> = {};
  const missing: string[] = [];

  for (const key of keys) {
    const cached = platformCache.get(key);
    if (cached && cached.expiresAt > now) out[key] = cached.value;
    else if (!missing.includes(key)) missing.push(key);
  }
  if (missing.length === 0) return out;

  const rows = await getControlDb()
    .select({ key: platformSettings.key, value: platformSettings.value })
    .from(platformSettings)
    .where(inArray(platformSettings.key, missing));

  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  const expiresAt = clock() + TTL_MS;
  for (const key of missing) {
    let value: string | null = byKey.get(key) ?? null;
    if (blank(value)) value = envFallback(key);
    platformCache.set(key, { value, expiresAt });
    out[key] = value;
  }
  return out;
}

/**
 * Read a tenant-scoped setting (e.g. district name, brand colors). Falls back
 * to the corresponding env var if the tenant has no row — env acts as the
 * global default for keys that have one.
 */
export async function getTenantSetting(key: string, tenantId: string): Promise<string | null> {
  return (await getTenantSettings([key], tenantId))[key];
}

/**
 * Whether minutes start from the agenda's public description. Off unless the
 * district saved "true": an item or section with no minutes of its own then
 * starts empty; on, it shows and exports the description it had on the
 * agenda. Only ever the starting text — anything a person has written wins
 * either way (see resolveNotes). No tenant context reads as the default (off).
 */
export async function getMinutesSeedFromAgenda(tenantId: string | null): Promise<boolean> {
  if (!tenantId) return false;
  return (await getTenantSetting("minutesSeedFromAgenda", tenantId)) === "true";
}

/**
 * How an exported minutes document sets its titles. "outline" keeps the agenda's
 * prefixes (1., A.) and indents items under their section; "narrative" drops the
 * prefixes and the indent, so each title just starts a new line. Outline unless
 * the district saved "narrative" — that is what the export did before the choice
 * existed. No tenant context reads as the default.
 */
export async function getMinutesExportStyle(
  tenantId: string | null
): Promise<"outline" | "narrative"> {
  if (!tenantId) return "outline";
  return (await getTenantSetting("minutesExportStyle", tenantId)) === "narrative"
    ? "narrative"
    : "outline";
}

/**
 * How a motion and its vote read in the minutes (`MotionStyle`): "lines" unless
 * the district saved another. Applies to the draft, the .docx, the Google Doc
 * and a newly exported document; minutes already exported keep their wording.
 * No tenant context reads as the default.
 */
export async function getMinutesMotionStyle(tenantId: string | null): Promise<MotionStyle> {
  if (!tenantId) return DEFAULT_MOTION_STYLE;
  const value = await getTenantSetting("minutesMotionStyle", tenantId);
  return isMotionStyle(value) ? value : DEFAULT_MOTION_STYLE;
}

/**
 * Where a district finishes its minutes: "app" finalizes the draft into one
 * document edited in BoardDrive (`src/lib/minutes/finalized.ts`), "google"
 * exports it to a Google Doc. BoardDrive unless the district saved "google" —
 * it needs no Google account, so it is the default. (Before the choice existed
 * Google was the only finish, so a district that never chose is moved to
 * BoardDrive for NEW finishes; meetings already exported keep their Google Doc.)
 */
export async function getMinutesFinishIn(tenantId: string | null): Promise<MinutesFinishIn> {
  if (!tenantId) return "app";
  const value = await getTenantSetting(MINUTES_FINISH_IN_SETTING_KEY, tenantId);
  return value === "google" ? "google" : "app";
}

/**
 * Read several of one tenant's settings in ONE query. Same reasoning as
 * `getPlatformSettings` — the root layout alone wants districtName, three
 * brand keys and a capability toggle, which used to be five separate round
 * trips against a five-row table.
 *
 * Deliberately takes an explicit key list rather than selecting the whole
 * table: `brandLogo` can hold an inline data URI, and a caller that only wants
 * `aiEnabled` should not drag a logo across the wire to get it.
 */
/**
 * In-flight tenant reads, keyed by district and key set. A page's parallel
 * loaders often miss on the same keys at once (the dashboard reaches
 * `reviewPreviewAudience` from two of them); they share one query instead of
 * each sending its own when the cache has just expired.
 */
const tenantInflight = new Map<string, Promise<Map<string, string>>>();

function readTenantRows(tenantId: string, keys: string[]): Promise<Map<string, string>> {
  const id = `${tenantId}|${[...keys].sort().join(",")}`;
  let pending = tenantInflight.get(id);
  if (!pending) {
    pending = (async () => {
      const db = await getTenantDb(tenantId);
      const rows = await db
        .select({ key: settings.key, value: settings.value })
        .from(settings)
        .where(inArray(settings.key, keys));
      return new Map(rows.map((r) => [r.key, r.value]));
    })().finally(() => tenantInflight.delete(id));
    tenantInflight.set(id, pending);
  }
  return pending;
}

export async function getTenantSettings(
  keys: string[],
  tenantId: string
): Promise<Record<string, string | null>> {
  const now = clock();
  const out: Record<string, string | null> = {};
  const missing: string[] = [];

  for (const key of keys) {
    const cached = tenantCache.get(`${tenantId}:${key}`);
    if (cached && cached.expiresAt > now) out[key] = cached.value;
    else if (!missing.includes(key)) missing.push(key);
  }
  if (missing.length === 0) return out;

  const byKey = await readTenantRows(tenantId, missing);
  const expiresAt = clock() + TTL_MS;
  for (const key of missing) {
    // driveRootFolderId used to need a special case here to keep multi-tenant
    // deployments off the shared env value. It no longer has an env fallback at
    // all (see ENV_FALLBACKS), so the general path is correct for it too.
    let value: string | null = byKey.get(key) ?? null;
    if (blank(value)) value = envFallback(key);
    tenantCache.set(`${tenantId}:${key}`, { value, expiresAt });
    out[key] = value;
  }
  return out;
}

/**
 * Read one tenant setting straight from the database, ignoring the cache — and
 * correct the cache with what comes back.
 *
 * For callers whose whole job is to report live truth about a district's
 * configuration, right after that configuration changed.
 *
 * The cache stores misses as well as hits, and `clearSettingsCache()` only
 * reaches the instance that runs it. So a read-after-write across two
 * serverless instances can legitimately see stale nothing: `/api/config/public`
 * caches `driveRootFolderId: null` when a page loads before Drive is
 * connected, the save lands on another instance and clears only that one, and
 * a check a second later on the first instance reports the folder as not
 * configured — for a folder that was just saved and is sitting in the row.
 *
 * That is exactly what the Drive setup run hit: share ✓, save ✓, then "Drive
 * root folder ID is not configured" as the last step. Waiting out the TTL
 * would have fixed it, which is the tell.
 *
 * Not a general-purpose reader. Everything on a request path should keep using
 * the cached one — this exists for the handful of deliberate, rare admin
 * actions where a 60-second-old miss must not be the answer.
 */
export async function getTenantSettingFresh(
  key: string,
  tenantId: string
): Promise<string | null> {
  const db = await getTenantDb(tenantId);
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, [key]));

  let value: string | null = rows[0]?.value ?? null;
  if (blank(value)) value = envFallback(key);
  tenantCache.set(`${tenantId}:${key}`, { value, expiresAt: clock() + TTL_MS });
  return value;
}

/**
 * Upsert one platform setting and drop it from the read cache.
 *
 * `PUT /api/platform/settings` writes the admin-entered ones inline; this is
 * for the values the *code* derives and stores — today the Stripe price map,
 * which is written by the catalog sync rather than typed by anyone. Deliberately
 * platform-only: a tenant setting written outside the allowlisted PUT route
 * would bypass the checks that make `driveRootFolderId` safe.
 */
export async function setPlatformSetting(key: string, value: string): Promise<void> {
  await getControlDb()
    .insert(platformSettings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: platformSettings.key,
      set: { value, updatedAt: new Date() },
    });
  platformCache.delete(key);
}
