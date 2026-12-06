-- Minute Maker recordings uploaded to hosted storage (audio-upload-session's
-- hosted branch) record their transcript source as 'audio-hosted'.
ALTER TYPE "public"."transcript_source" ADD VALUE IF NOT EXISTS 'audio-hosted';
