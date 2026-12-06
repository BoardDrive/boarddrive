-- Policy manuals move to hosted object storage: storage_key/storage_provider
-- replace drive_file_id (dropped in 0013).
--
-- Both new columns are NOT NULL, which cannot be added to a table with rows,
-- and a Drive-era row has no hosted key to backfill from. So a district with
-- manuals still registered has to be dealt with before this can apply.
--
-- This REFUSES rather than deleting them. An earlier draft ran an unconditional
-- DELETE on the assertion that only one district had used the Library and had
-- cleared it first — but migrate-fleet runs against every ACTIVE tenant at boot,
-- and if that assertion were wrong anywhere the district's whole Library and
-- every embedded chunk would be destroyed with no error and no audit trail.
-- Worse, the usual recovery ("the PDFs are still in their Drive Library folder")
-- died with this same change: the orphan-import route that could re-register
-- them is gone.
--
-- A raised exception is contained and visible instead: migrateOneTenant records
-- it in tenants.lastMigrationError, the fleet hash is not advanced, other
-- tenants continue, and an operator sees exactly which district needs clearing.
-- Fix by deleting the documents from Settings → Library (which also removes the
-- Drive files), then redeploy.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "policy_documents") THEN
    RAISE EXCEPTION
      'policy_documents still has rows. The Library moved to hosted storage and these rows point at Drive files with no hosted key, so they cannot be migrated automatically. Remove them from Settings -> Library, then redeploy.';
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "policy_documents" ADD COLUMN IF NOT EXISTS "storage_key" varchar(1024) NOT NULL;--> statement-breakpoint
ALTER TABLE "policy_documents" ADD COLUMN IF NOT EXISTS "storage_provider" varchar(32) NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "policy_documents_storage_key_idx" ON "policy_documents" USING btree ("storage_key");
