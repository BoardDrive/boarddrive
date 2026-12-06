-- Idempotent: an earlier push of this branch carried this table as 0039, and a
-- preview deploy may already have applied that to tenant databases this one
-- also migrates. Replaying must be a no-op there.
CREATE TABLE IF NOT EXISTS "help_video_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"video_key" varchar(100) NOT NULL,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"completed_at" timestamp,
	"reward_id" uuid,
	CONSTRAINT "help_video_views_user_id_video_key_unique" UNIQUE("user_id","video_key")
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "help_video_views" ADD CONSTRAINT "help_video_views_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "help_video_views_user_idx" ON "help_video_views" USING btree ("user_id");
