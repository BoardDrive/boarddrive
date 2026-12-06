-- Idempotent throughout. A tenant migration is applied to every database in
-- the fleet by migrate-fleet.ts, and a per-tenant failure is recorded in
-- tenants.lastMigrationError to be retried via
-- POST /api/admin/tenants/[tenantId]/migrate. That retry replays this file from
-- the top, so any statement that cannot run twice turns one recoverable hiccup
-- (a slow HNSW build, a missing extension) into a permanently wedged tenant —
-- and because migrations are sequential, every LATER tenant migration is
-- blocked behind it too. See CLAUDE.md, "Migrations".

-- pgvector, required by policy_chunks.embedding below.
-- Neon provides pgvector on every project. Local dev needs a pgvector-capable Postgres.
CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
DO $$ BEGIN
	CREATE TYPE "public"."policy_document_status" AS ENUM('PENDING', 'PROCESSING', 'READY', 'ERROR');
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "policy_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"policy_number" varchar(64),
	"policy_title" varchar(500),
	"page_number" integer DEFAULT 1 NOT NULL,
	"chunk_index" integer NOT NULL,
	"chunk_text" text NOT NULL,
	"embedding" vector(1024),
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "policy_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" varchar(500) NOT NULL,
	"file_name" varchar(500) NOT NULL,
	"drive_file_id" varchar(255) NOT NULL,
	"mime_type" varchar(255) NOT NULL,
	"file_size" integer DEFAULT 0 NOT NULL,
	"total_pages" integer,
	"status" "policy_document_status" DEFAULT 'PENDING' NOT NULL,
	"error_message" text,
	"chunk_count" integer DEFAULT 0 NOT NULL,
	"uploaded_by" uuid,
	"indexed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "policy_queries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" varchar(200) NOT NULL,
	"question" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "policy_chunks" ADD CONSTRAINT "policy_chunks_document_id_policy_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."policy_documents"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "policy_documents" ADD CONSTRAINT "policy_documents_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "policy_queries" ADD CONSTRAINT "policy_queries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
	WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "policy_chunks_document_idx" ON "policy_chunks" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "policy_chunks_document_order_idx" ON "policy_chunks" USING btree ("document_id","chunk_index");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "policy_documents_status_idx" ON "policy_documents" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "policy_queries_user_idx" ON "policy_queries" USING btree ("user_id","created_at");--> statement-breakpoint
-- Lexical + vector search support for hybrid retrieval. Neither shape is expressible in Drizzle schema.
ALTER TABLE "policy_chunks"
	ADD COLUMN IF NOT EXISTS "chunk_tsv" tsvector
	GENERATED ALWAYS AS (
		to_tsvector('english', coalesce("policy_number", '') || ' ' || coalesce("policy_title", '') || ' ' || "chunk_text")
	) STORED;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "policy_chunks_tsv_idx" ON "policy_chunks" USING GIN ("chunk_tsv");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "policy_chunks_embedding_idx" ON "policy_chunks" USING hnsw ("embedding" vector_cosine_ops);
