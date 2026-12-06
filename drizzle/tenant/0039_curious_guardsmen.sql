ALTER TABLE "phone_calls" ALTER COLUMN "meeting_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN IF NOT EXISTS "kind" varchar(32) DEFAULT 'briefing' NOT NULL;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN IF NOT EXISTS "result_sent_at" timestamp;