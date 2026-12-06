ALTER TABLE "disclosure_log" ADD COLUMN "actor_user_id" uuid;--> statement-breakpoint
ALTER TABLE "disclosure_log" ADD COLUMN "actor_label" varchar(255);