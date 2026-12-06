ALTER TABLE "item_minutes" ADD COLUMN IF NOT EXISTS "voted_at" timestamp;--> statement-breakpoint
ALTER TABLE "section_minutes" ADD COLUMN IF NOT EXISTS "voted_at" timestamp;
