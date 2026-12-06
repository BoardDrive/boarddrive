/**
 * The columns `bd_reviewer` (the platform review tool's SQL role) may read,
 * table by table. Everything else stays refused by Postgres, so this list IS
 * what the review tool can see of a district's data. Decided with the owner on
 * 2026-11-14: login and user activity (names, email and role included) and
 * meeting metadata (title and location included); no agenda, minutes,
 * transcript or attachment text, no phone numbers, photos or credentials.
 *
 * Tenant migration 0049 grants exactly these. `reviewer-grants.test.ts` fails
 * if the migration and this list disagree, or if a column on
 * FORBIDDEN_COLUMNS appears here — widening the list is a decision, and it
 * goes through a new migration and that test, not a quick edit.
 */
export const REVIEWER_COLUMN_GRANTS: Record<string, readonly string[]> = {
  // ── People and activity ─────────────────────────────────────────────
  users: [
    "id", "email", "secondary_email", "name", "role", "email_verified",
    "must_change_password", "last_seen_at", "created_at", "updated_at",
  ],
  login_history: ["id", "user_id", "login_at", "provider"],
  tour_completions: ["id", "user_id", "tour_id", "completed_at"],
  help_video_views: ["id", "user_id", "video_key", "started_at", "completed_at", "reward_id"],
  // Who asked and where, not what they asked.
  help_questions: ["id", "user_id", "role", "route", "cited_topic_ids", "answered", "created_at"],
  policy_queries: ["id", "user_id", "created_at"],
  phone_calls: [
    "id", "kind", "meeting_id", "user_id", "status", "connected_at", "ended_at",
    "duration_seconds", "result_sent_at", "created_at",
  ],
  mcp_tokens: [
    "id", "user_id", "name", "client_id", "expires_at", "refresh_expires_at",
    "last_used_at", "revoked_at", "created_at",
  ],
  disclosure_log: [
    "id", "attachment_id", "meeting_id", "agenda_item_id", "event", "ai_consent",
    "actor_user_id", "actor_label", "override_by_user_id", "was_private", "provider",
    "model", "pii_counts", "created_at",
  ],
  ai_usage_counters: ["day", "bucket", "count", "updated_at"],
  jobs: [
    "id", "meeting_id", "agenda_item_id", "type", "job_status", "step",
    "created_at", "started_at", "completed_at",
  ],

  // ── Meetings and their structure ────────────────────────────────────
  meetings: [
    "id", "title", "type", "date", "time", "location", "status",
    "auto_minutes_submitted_at", "ai_summary_visible_to_board",
    "podcast_audio_visible_to_board", "phone_briefing_visible_to_board",
    "motions_in_notes", "published_at", "created_at", "updated_at",
  ],
  sections: [
    "id", "meeting_id", "sort_order", "is_private", "description_is_private",
    "description_is_ready", "motion_is_ready", "motion_sort_order", "created_at", "updated_at",
  ],
  agenda_items: [
    "id", "section_id", "sort_order", "status", "is_private", "recommended_action_type",
    "created_by", "ai_summary_at", "item_summary_at", "created_at", "updated_at",
  ],
  attachments: [
    "id", "agenda_item_id", "storage_provider", "mime_type", "file_size", "sort_order",
    "is_private", "ai_consent", "ai_summary_at", "created_at", "updated_at",
  ],
  minutes: ["id", "meeting_id", "minute_status", "approved_at", "created_by", "created_at", "updated_at"],
  meeting_transcripts: ["id", "meeting_id", "job_id", "source", "duration_seconds", "text_chars", "created_at"],
};

/**
 * Never granted, in any table: free text that can carry closed-session
 * content or student names, contact details beyond email, photos,
 * credentials, and pointers to stored files. The test checks every grant
 * against this list.
 */
export const FORBIDDEN_COLUMNS: ReadonlySet<string> = new Set([
  // free text
  "description", "content", "notes", "motion", "motion_text", "recommended_action",
  "ai_summary", "item_summary", "html_content", "podcast_script", "segments",
  "question", "result", "payload", "detail", "error_message", "votes",
  "header_title", "header_org_name", "header_location", "file_name",
  // contact and identity beyond name/email
  "phone", "to_number", "image",
  // credentials
  "password_hash", "token_hash", "refresh_token_hash", "hint", "access_token",
  "refresh_token", "id_token", "session_token", "token", "twilio_call_sid",
  "board_packet_signature",
  // pointers to stored files
  "storage_key", "audio_storage_key", "drive_file_id", "audio_drive_file_id", "url",
  "drive_folder_id", "public_packet_drive_id", "board_packet_drive_id",
  "published_agenda_drive_id", "public_record_agenda_drive_id",
  "podcast_audio_drive_id", "summary_pdf_drive_id",
]);

/**
 * `title` is free text on most tables (agenda items, sections, policy queries).
 * It is granted only where the owner chose it: meeting titles, which are public
 * notice once published.
 */
export const TITLE_ALLOWED_ON: ReadonlySet<string> = new Set(["meetings"]);

/** The GRANT statements migration 0049 must contain, one per table. */
export function grantStatements(): string[] {
  return Object.entries(REVIEWER_COLUMN_GRANTS).map(
    ([table, cols]) =>
      `GRANT SELECT (${cols.map((c) => `"${c}"`).join(", ")}) ON "${table}" TO bd_reviewer;`
  );
}
