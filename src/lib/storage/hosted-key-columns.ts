import { gt, type SQL } from "drizzle-orm";
import {
  attachments,
  meetingRecordings,
  meetingTranscripts,
  minutesFiles,
  policyDocuments,
} from "@/lib/db/schema";

/**
 * Every table that holds hosted object keys, paired with its key column.
 *
 * This list is what the orphan sweep (`/api/cron/storage-orphans`) treats as
 * "in use". A table with a `storage_key` column missing from here has its
 * objects deleted 24 hours after upload, leaving rows pointing at nothing — a
 * failure that surfaces a day later, long after the deploy that caused it, and
 * looks like storage corruption rather than a forgotten query.
 *
 * It is a list rather than N inline queries so the omission is visible in one
 * place, and so `hosted-key-columns.test.ts` can check it against the schema:
 * that test fails the moment another table gains a `storage_key` without being
 * added here.
 */
export const HOSTED_KEY_SOURCES: ReadonlyArray<{
  table:
    | typeof attachments
    | typeof minutesFiles
    | typeof policyDocuments
    | typeof meetingTranscripts
    | typeof meetingRecordings;
  column:
    | typeof attachments.storageKey
    | typeof minutesFiles.storageKey
    | typeof policyDocuments.storageKey
    | typeof meetingTranscripts.storageKey
    | typeof meetingTranscripts.audioStorageKey
    | typeof meetingRecordings.audioStorageKey;
  /**
   * Narrows "in use" to rows whose claim has not lapsed. A key only some rows
   * still claim is a retention rule: once the condition fails, the sweep
   * deletes the object as unclaimed. Absent: every row's key is claimed.
   */
  stillClaimed?: () => SQL;
}> = [
  { table: attachments, column: attachments.storageKey },
  { table: minutesFiles, column: minutesFiles.storageKey },
  { table: policyDocuments, column: policyDocuments.storageKey },
  { table: meetingTranscripts, column: meetingTranscripts.storageKey },
  // Uploaded meeting audio, kept 90 days for the Minute Maker's player. Past
  // its expiry it stops being claimed and the sweep deletes it. A null expiry
  // claims nothing, so a key written without one cannot be kept forever.
  {
    table: meetingTranscripts,
    column: meetingTranscripts.audioStorageKey,
    stillClaimed: () => gt(meetingTranscripts.audioExpiresAt, new Date()),
  },
  // A recording added just to listen to (no Minute Maker run): the same 90
  // days, the same rule.
  {
    table: meetingRecordings,
    column: meetingRecordings.audioStorageKey,
    stillClaimed: () => gt(meetingRecordings.audioExpiresAt, new Date()),
  },
];
