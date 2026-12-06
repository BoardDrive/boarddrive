-- Billing: per-district subscription state + the discounts we create in Stripe.
--
-- Hand-edited from the drizzle-kit output to be idempotent, in the same style
-- as 0008. The control DB is SHARED across every deploy of every branch, so a
-- preview deployment can apply part of this before it merges; the next build
-- replays it and would die on "type already exists", taking production deploys
-- with it. The journal entry is the generated one — only the statements below
-- were rewritten.
DO $$ BEGIN
	CREATE TYPE "public"."billing_interval" AS ENUM('month', 'year');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	CREATE TYPE "public"."discount_duration" AS ENUM('forever', 'once');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	CREATE TYPE "public"."discount_kind" AS ENUM('ASSIGNED', 'PROMO_CODE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "billing_discounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid,
	"kind" "discount_kind" NOT NULL,
	"label" varchar(255) NOT NULL,
	"duration" "discount_duration" NOT NULL,
	"percent_off" integer,
	"amount_off_cents" integer,
	"code" varchar(64),
	"stripe_coupon_id" varchar(255) NOT NULL,
	"stripe_promotion_code_id" varchar(255),
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tenant_billing" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"stripe_customer_id" varchar(255),
	"stripe_subscription_id" varchar(255),
	"stripe_schedule_id" varchar(255),
	"interval" "billing_interval",
	"status" varchar(50),
	"current_period_end" timestamp,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"pending_plan" "plan",
	"pending_interval" "billing_interval",
	"pending_effective_at" timestamp,
	"plan_locked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "billing_discounts" ADD CONSTRAINT "billing_discounts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "tenant_billing" ADD CONSTRAINT "tenant_billing_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
