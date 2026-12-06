CREATE TYPE "public"."policy_document_role" AS ENUM('TEACHER_CONTRACT', 'LEARNING_PLAN');--> statement-breakpoint
ALTER TABLE "policy_documents" ADD COLUMN "role" "policy_document_role";--> statement-breakpoint
-- Carry forward whatever a district already marked under the boolean this
-- column replaces. Hand-added: drizzle-kit generates the shape change, never
-- the data move, and the boolean is dropped in the next migration — so a
-- district that marked its contract yesterday would silently lose it.
UPDATE "policy_documents" SET "role" = 'TEACHER_CONTRACT' WHERE "is_teacher_contract" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "policy_documents_one_per_role" ON "policy_documents" USING btree ("role") WHERE "policy_documents"."role" IS NOT NULL;