-- Column-level reads for bd_reviewer, the platform review tool's SQL role
-- (0048). The list and the reasons live in src/lib/db/reviewer-grants.ts,
-- which reviewer-grants.test.ts holds this file to: login and user activity
-- (names, email and role included) and meeting metadata (title and location
-- included). No agenda, minutes, transcript or attachment text; no phone
-- numbers, photos or credentials. A column not named here stays refused.
--
-- Column grants, not table grants, so `SELECT *` on these tables is still
-- refused: a query must name the columns it reads.
GRANT SELECT ("id", "email", "secondary_email", "name", "role", "email_verified", "must_change_password", "last_seen_at", "created_at", "updated_at") ON "users" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "login_at", "provider") ON "login_history" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "tour_id", "completed_at") ON "tour_completions" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "video_key", "started_at", "completed_at", "reward_id") ON "help_video_views" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "role", "route", "cited_topic_ids", "answered", "created_at") ON "help_questions" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "created_at") ON "policy_queries" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "kind", "meeting_id", "user_id", "status", "connected_at", "ended_at", "duration_seconds", "result_sent_at", "created_at") ON "phone_calls" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "user_id", "name", "client_id", "expires_at", "refresh_expires_at", "last_used_at", "revoked_at", "created_at") ON "mcp_tokens" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "attachment_id", "meeting_id", "agenda_item_id", "event", "ai_consent", "actor_user_id", "actor_label", "override_by_user_id", "was_private", "provider", "model", "pii_counts", "created_at") ON "disclosure_log" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("day", "bucket", "count", "updated_at") ON "ai_usage_counters" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "meeting_id", "agenda_item_id", "type", "job_status", "step", "created_at", "started_at", "completed_at") ON "jobs" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "title", "type", "date", "time", "location", "status", "auto_minutes_submitted_at", "ai_summary_visible_to_board", "podcast_audio_visible_to_board", "phone_briefing_visible_to_board", "motions_in_notes", "published_at", "created_at", "updated_at") ON "meetings" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "meeting_id", "sort_order", "is_private", "description_is_private", "description_is_ready", "motion_is_ready", "motion_sort_order", "created_at", "updated_at") ON "sections" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "section_id", "sort_order", "status", "is_private", "recommended_action_type", "created_by", "ai_summary_at", "item_summary_at", "created_at", "updated_at") ON "agenda_items" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "agenda_item_id", "storage_provider", "mime_type", "file_size", "sort_order", "is_private", "ai_consent", "ai_summary_at", "created_at", "updated_at") ON "attachments" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "meeting_id", "minute_status", "approved_at", "created_by", "created_at", "updated_at") ON "minutes" TO bd_reviewer;
--> statement-breakpoint
GRANT SELECT ("id", "meeting_id", "job_id", "source", "duration_seconds", "text_chars", "created_at") ON "meeting_transcripts" TO bd_reviewer;
