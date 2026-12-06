CREATE TABLE "disclosure_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"attachment_id" uuid,
	"meeting_id" uuid,
	"agenda_item_id" uuid,
	"event" varchar(50) NOT NULL,
	"ai_consent" boolean DEFAULT false NOT NULL,
	"override_by_user_id" uuid,
	"was_private" boolean DEFAULT false NOT NULL,
	"provider" varchar(50),
	"model" varchar(100),
	"pii_counts" jsonb,
	"detail" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "ai_consent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "disclosure_log_attachment_idx" ON "disclosure_log" USING btree ("attachment_id");--> statement-breakpoint
CREATE INDEX "disclosure_log_meeting_idx" ON "disclosure_log" USING btree ("meeting_id");--> statement-breakpoint
CREATE INDEX "disclosure_log_created_at_idx" ON "disclosure_log" USING btree ("created_at");--> statement-breakpoint
-- Backfill ai_consent by evidence, not by blanket default. A row that already
-- carries an ai_summary demonstrably reached the vendor, so permitting
-- regeneration adds no new exposure. Everything else stays denied: a blanket
-- TRUE would silently re-authorize files that should never have been sent.
UPDATE "attachments" SET "ai_consent" = true WHERE "ai_summary" IS NOT NULL;
