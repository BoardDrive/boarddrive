-- Attachment privacy check (beta attachmentPrivacyCheckEnabled): the check's
-- result per attachment, and who acknowledged a flagged file at publish.
-- All nullable; null means never checked. See src/lib/db/schema.ts.
ALTER TABLE "attachments" ADD COLUMN IF NOT EXISTS "privacy_level" varchar(16);--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN IF NOT EXISTS "privacy_reasons" jsonb;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN IF NOT EXISTS "privacy_checked_at" timestamp;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN IF NOT EXISTS "privacy_acknowledged_at" timestamp;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN IF NOT EXISTS "privacy_acknowledged_by" varchar(320);