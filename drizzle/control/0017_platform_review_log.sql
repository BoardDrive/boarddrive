CREATE TABLE IF NOT EXISTS "platform_review_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_email" varchar(255) NOT NULL,
	"tool" varchar(64) NOT NULL,
	"district" varchar(100),
	"input" text,
	"ok" boolean NOT NULL,
	"result_bytes" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "platform_review_log_created_idx" ON "platform_review_log" USING btree ("created_at");