CREATE TABLE IF NOT EXISTS "tenant_domains" (
	"domain" varchar(253) PRIMARY KEY NOT NULL,
	"tenant_id" uuid,
	"reserved_by_email" varchar(255),
	"reserved_at" timestamp DEFAULT now() NOT NULL,
	"claimed_at" timestamp
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "tenant_domains" ADD CONSTRAINT "tenant_domains_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;
