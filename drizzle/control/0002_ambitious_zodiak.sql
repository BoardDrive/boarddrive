ALTER TYPE "public"."plan" ADD VALUE IF NOT EXISTS 'LITE' BEFORE 'DEFAULT';--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "lite_content_root" text;
