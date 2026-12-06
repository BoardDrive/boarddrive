-- Idempotent by requirement: the control DB is shared across every deploy of
-- every branch, so a preview deployment can apply this before it merges and the
-- next build replays it. See the Migrations section of CLAUDE.md.
CREATE TABLE IF NOT EXISTS "pricing_group_domains" (
	"domain" varchar(253) PRIMARY KEY NOT NULL,
	"pricing_group_id" uuid NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "pricing_group_domains" ADD CONSTRAINT "pricing_group_domains_pricing_group_id_pricing_groups_id_fk" FOREIGN KEY ("pricing_group_id") REFERENCES "public"."pricing_groups"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;
