import { MissingTenantError } from "./types";

const UNSAFE_NAME = /[^a-zA-Z0-9._-]+/g;

export function sanitizeFileName(fileName: string): string {
  const base = fileName.split(/[/\\]/).pop() || "file";
  const cleaned = base.replace(UNSAFE_NAME, "_").replace(/^\.+/, "") || "file";
  return cleaned.slice(0, 180);
}

export function incomingPrefix(tenantId: string): string {
  return `tenants/${tenantId}/incoming`;
}

export function tenantPrefix(tenantId: string): string {
  return `tenants/${tenantId}/`;
}

export function incomingAttachmentPath(opts: {
  tenantId: string;
  meetingId: string;
  sectionId: string;
  itemId: string;
  uploadId: string;
  fileName: string;
}): string {
  return [
    incomingPrefix(opts.tenantId),
    "attachments",
    opts.meetingId,
    opts.sectionId,
    opts.itemId,
    opts.uploadId,
    sanitizeFileName(opts.fileName),
  ].join("/");
}

export function incomingMinutesPath(opts: {
  tenantId: string;
  meetingId: string;
  uploadId: string;
  fileName: string;
}): string {
  return [
    incomingPrefix(opts.tenantId),
    "minutes",
    opts.meetingId,
    opts.uploadId,
    sanitizeFileName(opts.fileName),
  ].join("/");
}

/**
 * Where a Minute Maker recording lands when the district writes to hosted
 * storage.
 *
 * Deliberately claimed by no table: the recording is input to one
 * transcription, and the transcript it produces is the record
 * (`meeting_transcripts`). Leaving it unclaimed under `incoming/` means the
 * orphan sweep deletes the raw audio a day after upload — long after the
 * transcription step has read it, and a re-run reads the stored transcript,
 * not the audio.
 */
export function incomingMinutesAudioPath(opts: {
  tenantId: string;
  meetingId: string;
  uploadId: string;
  fileName: string;
}): string {
  return [
    incomingPrefix(opts.tenantId),
    "minutes-audio",
    opts.meetingId,
    opts.uploadId,
    sanitizeFileName(opts.fileName),
  ].join("/");
}

/**
 * Where an uploaded policy manual lands.
 *
 * Under `incoming/` like the other client uploads, and for the same reason:
 * the bytes arrive before any row points at them. That means the orphan sweep
 * (`/api/cron/storage-orphans`) owns these keys and MUST count
 * `policy_documents.storage_key` as in-use — it deletes anything under this
 * prefix older than a day with no row behind it, so a sweep that does not know
 * about the Library deletes every manual it has.
 *
 * Unlike attachments, the key carries no parent ids to re-parse: a policy
 * document belongs to the district, not to a meeting.
 */
export function incomingPolicyPath(opts: {
  tenantId: string;
  uploadId: string;
  fileName: string;
}): string {
  return [
    incomingPrefix(opts.tenantId),
    "policies",
    opts.uploadId,
    sanitizeFileName(opts.fileName),
  ].join("/");
}

/**
 * Where an AI Minute Maker transcript body lands.
 *
 * Under `incoming/` like the client uploads, for the mirror-image reason: the
 * object is written before the `meeting_transcripts` row that points at it, so
 * a pipeline that dies between the two leaves bytes nothing claims. The orphan
 * sweep cleans exactly that up — and, for the same reason, deletes every
 * stored transcript if `meeting_transcripts.storage_key` is ever dropped from
 * HOSTED_KEY_SOURCES.
 *
 * Keyed by job rather than by meeting: a re-run is a new transcript, not a
 * replacement (see the table comment in src/lib/db/schema.ts).
 */
export function incomingTranscriptPath(opts: {
  tenantId: string;
  meetingId: string;
  jobId: string;
}): string {
  return [
    incomingPrefix(opts.tenantId),
    "transcripts",
    opts.meetingId,
    `${opts.jobId}.txt`,
  ].join("/");
}

export function assertKeyForTenant(key: string, tenantId: string): void {
  if (!tenantId || tenantId === "null") {
    throw new MissingTenantError();
  }
  // Checked before the prefix, because `tenants/{id}/../other/x` passes a
  // startsWith test while naming something outside the prefix. Whether that
  // actually escapes depends on the store normalizing `..`, which is not a
  // guarantee worth resting tenant isolation on — so reject the shape instead.
  // No legitimate key contains one: sanitizeFileName strips separators and
  // leading dots, and every path segment we build is an id or a fixed word.
  if (key.startsWith("/") || key.split("/").some((segment) => segment === "..")) {
    throw new Error("Hosted object key is not a normalized path");
  }
  const prefix = tenantPrefix(tenantId);
  if (!key.startsWith(prefix)) {
    throw new Error("Hosted object key is outside this tenant's prefix");
  }
}

/**
 * Help-article videos are platform-wide (one video plays for every district),
 * so they live outside `tenants/*` entirely and are never touched by the
 * tenant orphan-sweep cron, which only ever lists `tenants/{id}/incoming/`.
 */
export function platformHelpPrefix(topicId: string): string {
  return `platform/help/${topicId}/`;
}

export function platformHelpVideoPath(opts: {
  topicId: string;
  uploadId: string;
  fileName: string;
}): string {
  return [
    "platform",
    "help",
    opts.topicId,
    opts.uploadId,
    sanitizeFileName(opts.fileName),
  ].join("/");
}

export function assertKeyForPlatformHelp(key: string, topicId: string): void {
  if (key.startsWith("/") || key.split("/").some((segment) => segment === "..")) {
    throw new Error("Hosted object key is not a normalized path");
  }
  const prefix = platformHelpPrefix(topicId);
  if (!key.startsWith(prefix)) {
    throw new Error("Hosted object key is outside this topic's help-video prefix");
  }
}

export function parseIncomingAttachmentKey(
  key: string,
  tenantId: string
): { meetingId: string; sectionId: string; itemId: string } | null {
  assertKeyForTenant(key, tenantId);
  const parts = key.split("/");
  // tenants/{tid}/incoming/attachments/{meetingId}/{sectionId}/{itemId}/{uploadId}/{name}
  if (parts.length < 8) return null;
  if (parts[2] !== "incoming" || parts[3] !== "attachments") return null;
  return { meetingId: parts[4], sectionId: parts[5], itemId: parts[6] };
}

export function parseIncomingMinutesKey(
  key: string,
  tenantId: string
): { meetingId: string } | null {
  assertKeyForTenant(key, tenantId);
  const parts = key.split("/");
  // tenants/{tid}/incoming/minutes/{meetingId}/{uploadId}/{name}
  if (parts.length < 7) return null;
  if (parts[2] !== "incoming" || parts[3] !== "minutes") return null;
  return { meetingId: parts[4] };
}

export function parseIncomingMinutesAudioKey(
  key: string,
  tenantId: string
): { meetingId: string } | null {
  assertKeyForTenant(key, tenantId);
  const parts = key.split("/");
  // tenants/{tid}/incoming/minutes-audio/{meetingId}/{uploadId}/{name}
  if (parts.length !== 7) return null;
  if (parts[2] !== "incoming" || parts[3] !== "minutes-audio") return null;
  if (!parts[4] || !parts[5] || !parts[6]) return null;
  return { meetingId: parts[4] };
}

export function parseIncomingPolicyKey(
  key: string,
  tenantId: string
): { uploadId: string } | null {
  assertKeyForTenant(key, tenantId);
  const parts = key.split("/");
  // tenants/{tid}/incoming/policies/{uploadId}/{name}
  if (parts.length !== 6) return null;
  if (parts[2] !== "incoming" || parts[3] !== "policies") return null;
  if (!parts[4] || !parts[5]) return null;
  return { uploadId: parts[4] };
}

export function isIncomingKey(key: string): boolean {
  return /\/incoming\//.test(key);
}

/**
 * Where a file pulled back out of Google Drive lands in hosted storage.
 *
 * Keyed on the row id rather than a fresh uuid, unlike the `incoming/` paths
 * above, and that is the whole point: the Drive → hosted migration writes the
 * object BEFORE it commits the row, so a crash between the two leaves an
 * orphan. A deterministic key means the retry overwrites that orphan instead
 * of stacking a second copy beside it, and the migration converges however
 * many times it is interrupted.
 *
 * Deliberately outside `incoming/`, which the orphan sweep
 * (`/api/cron/storage-orphans`) owns: that sweep deletes anything under its
 * prefix older than a day with no row pointing at it, and these objects are
 * written while no row points at them yet.
 */
export function restoredAttachmentPath(opts: {
  tenantId: string;
  attachmentId: string;
  fileName: string;
}): string {
  return [
    `tenants/${opts.tenantId}`,
    "restored",
    "attachments",
    opts.attachmentId,
    sanitizeFileName(opts.fileName),
  ].join("/");
}

export function restoredMinutesPath(opts: {
  tenantId: string;
  minutesFileId: string;
  fileName: string;
}): string {
  return [
    `tenants/${opts.tenantId}`,
    "restored",
    "minutes",
    opts.minutesFileId,
    sanitizeFileName(opts.fileName),
  ].join("/");
}
