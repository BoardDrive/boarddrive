CREATE TABLE IF NOT EXISTS "settings_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" varchar(255) NOT NULL,
	"old_value" text,
	"new_value" text,
	"redacted" boolean DEFAULT false NOT NULL,
	"actor_user_id" uuid,
	"actor_label" varchar(255),
	"acting_as_label" varchar(255),
	"source" varchar(50) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "settings_audit_key_created_idx" ON "settings_audit" USING btree ("key","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "settings_audit_created_at_idx" ON "settings_audit" USING btree ("created_at");