ALTER TABLE "agenda_items" ADD COLUMN IF NOT EXISTS "item_summary" text;--> statement-breakpoint
ALTER TABLE "agenda_items" ADD COLUMN IF NOT EXISTS "item_summary_at" timestamp;