CREATE TABLE IF NOT EXISTS "ai_usage_counters" (
	"day" varchar(10) NOT NULL,
	"bucket" varchar(64) NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ai_usage_counters_day_bucket_pk" PRIMARY KEY("day","bucket")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_usage_counters_day_idx" ON "ai_usage_counters" USING btree ("day");
