-- The Minute Maker's Transcript dialog plays the recording an entry was
-- written from. Uploaded audio is claimed until audio_expires_at (90 days),
-- then the orphan sweep deletes it; Drive recordings are referenced, not copied.
ALTER TABLE "meeting_transcripts" ADD COLUMN IF NOT EXISTS "audio_storage_key" varchar(1024);--> statement-breakpoint
ALTER TABLE "meeting_transcripts" ADD COLUMN IF NOT EXISTS "audio_drive_file_id" varchar(256);--> statement-breakpoint
ALTER TABLE "meeting_transcripts" ADD COLUMN IF NOT EXISTS "audio_mime_type" varchar(128);--> statement-breakpoint
ALTER TABLE "meeting_transcripts" ADD COLUMN IF NOT EXISTS "audio_expires_at" timestamp;
