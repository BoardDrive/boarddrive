-- Idempotent throughout, for the reason spelled out at the top of
-- 0008_complete_cable.sql: migrate-fleet.ts applies this to every database in
-- the fleet, and a per-tenant failure is retried by replaying the file from the
-- top. A statement that cannot run twice turns one recoverable hiccup into a
-- permanently wedged tenant, and blocks every later tenant migration behind it.

DO $$ BEGIN
	CREATE TYPE "public"."agenda_intake_status" AS ENUM('CREATED', 'REJECTED', 'FAILED');
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agenda_intake_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"message_id" varchar(500) NOT NULL,
	"from_email" varchar(255) NOT NULL,
	"subject" varchar(500),
	"status" "agenda_intake_status" DEFAULT 'FAILED' NOT NULL,
	"reason" varchar(64),
	"detail" text,
	"user_id" uuid,
	"meeting_id" uuid,
	"agenda_item_id" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "agenda_intake_messages" ADD CONSTRAINT "agenda_intake_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "agenda_intake_messages" ADD CONSTRAINT "agenda_intake_messages_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "agenda_intake_messages" ADD CONSTRAINT "agenda_intake_messages_agenda_item_id_agenda_items_id_fk" FOREIGN KEY ("agenda_item_id") REFERENCES "public"."agenda_items"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- The unique index IS the idempotency guarantee the webhook relies on: the
-- claim in intake.ts is an INSERT ... ON CONFLICT DO NOTHING against it, so a
-- retried delivery loses the insert instead of racing to a second agenda item.
CREATE UNIQUE INDEX IF NOT EXISTS "agenda_intake_messages_message_id_idx" ON "agenda_intake_messages" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agenda_intake_messages_created_at_idx" ON "agenda_intake_messages" USING btree ("created_at");
