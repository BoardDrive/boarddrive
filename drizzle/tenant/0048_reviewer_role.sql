-- bd_reviewer: the role the platform review tool's SQL runs as
-- (src/lib/db/reviewer.ts). It is granted NOTHING on purpose. A role with no
-- table privileges can read the system catalogs (tables, columns, indexes,
-- sizes, settings) and no row of district data, and Postgres enforces that
-- rather than the tool.
--
-- Created NOLOGIN here because migration SQL is the same for every tenant and
-- cannot carry a password. The app gives it LOGIN and a password derived from
-- TENANT_DB_CRED_KEY the first time it connects (ensureReviewerLogin).
--
-- Do not GRANT this role anything, and do not grant it membership in any
-- other role: `reviewer.integration.test.ts` asserts it cannot read a row.
--
-- Roles are cluster-wide. Local tenants share one Postgres server, so every
-- statement here must survive running once per tenant database.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bd_reviewer') THEN
    CREATE ROLE bd_reviewer NOLOGIN NOINHERIT CONNECTION LIMIT 3;
  END IF;
END
$$;
--> statement-breakpoint
ALTER ROLE bd_reviewer SET default_transaction_read_only = on;
--> statement-breakpoint
ALTER ROLE bd_reviewer SET statement_timeout = '5s';
