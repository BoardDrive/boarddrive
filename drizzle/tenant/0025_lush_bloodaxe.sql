-- Trigram indexes for the archive's text search.
--
-- The search matches `ILIKE '%term%'` against meeting titles, section titles,
-- and item titles and descriptions. A leading wildcard cannot use a btree
-- index, so every search was a sequential scan over the district's whole
-- archive — including each agenda item's full rich-text body. Fine at hundreds
-- of items, seconds at tens of thousands, and it grew with every meeting held.
--
-- `gin_trgm_ops` is the one index type that answers an unanchored LIKE, and it
-- needs the pg_trgm extension, which drizzle-kit cannot express in the schema
-- (the same reason the pgvector HNSW and tsvector GIN indexes in 0008 are
-- hand-written here). Creating it is idempotent and safe to replay.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agenda_items_title_trgm_idx" ON "agenda_items" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agenda_items_description_trgm_idx" ON "agenda_items" USING gin ("description" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meetings_title_trgm_idx" ON "meetings" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sections_title_trgm_idx" ON "sections" USING gin ("title" gin_trgm_ops);
