-- Idempotent by requirement: the control DB is shared across every deploy of
-- every branch, so a preview deployment can apply this before it merges and the
-- next build replays it. See the Migrations section of CLAUDE.md.
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "hosted_storage" jsonb;
