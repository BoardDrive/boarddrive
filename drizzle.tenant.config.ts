import { defineConfig } from "drizzle-kit";

// Per-tenant database schema. Migrations in drizzle/tenant only ever run
// against freshly provisioned tenant databases (or via the fleet migrator),
// never against the control DB. Generate with `npm run db:generate:tenant`.
// dbCredentials is only used by `db:studio:tenant` / `drizzle-kit push`
// against a local dev tenant database — point TENANT_DEV_DATABASE_URL there.
export default defineConfig({
  schema: "./src/lib/db/schema.ts",
  out: "./drizzle/tenant",
  dialect: "postgresql",
  dbCredentials: {
    url:
      process.env.TENANT_DEV_DATABASE_URL ||
      "postgresql://localhost:5432/bd_tenant_dev",
  },
});
