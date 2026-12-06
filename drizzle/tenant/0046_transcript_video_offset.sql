-- How far a YouTube video runs ahead of its transcript, set once per run in the
-- Minute Maker's Transcript dialog. Zero for every other source.
ALTER TABLE "meeting_transcripts" ADD COLUMN IF NOT EXISTS "video_offset_ms" integer DEFAULT 0 NOT NULL;
