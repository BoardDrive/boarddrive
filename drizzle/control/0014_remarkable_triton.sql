-- Idempotent by requirement: the control DB is shared across every deploy of
-- every branch, so a preview deployment can apply this before it merges and the
-- next build replays it. See the Migrations section of CLAUDE.md.
CREATE TABLE IF NOT EXISTS "help_video_rewards" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"email" varchar(255) NOT NULL,
	"name" varchar(255) NOT NULL,
	"amount_cents" integer NOT NULL,
	"videos_counted" integer NOT NULL,
	"status" varchar(20) NOT NULL,
	"tremendous_order_id" varchar(100),
	"error" text,
	"decided_by_email" varchar(255),
	"decided_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "help_video_rewards" ADD CONSTRAINT "help_video_rewards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "help_video_rewards_tenant_user_idx" ON "help_video_rewards" USING btree ("tenant_id","user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "help_video_rewards_email_idx" ON "help_video_rewards" USING btree ("email");
