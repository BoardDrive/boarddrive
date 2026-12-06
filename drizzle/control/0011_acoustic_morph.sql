-- Idempotent by requirement: the control DB is shared across every deploy of
-- every branch, so a preview deployment can apply this before it merges and the
-- next build replays it. See the Migrations section of CLAUDE.md.
CREATE TABLE IF NOT EXISTS "pricing_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" varchar(64) NOT NULL,
	"name" varchar(255) NOT NULL,
	"annual_cents" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "pricing_groups_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "pricing_group_id" uuid;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "tenants" ADD CONSTRAINT "tenants_pricing_group_id_pricing_groups_id_fk" FOREIGN KEY ("pricing_group_id") REFERENCES "public"."pricing_groups"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;
