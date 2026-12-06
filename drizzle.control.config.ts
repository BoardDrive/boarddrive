import { defineConfig } from "drizzle-kit";

// Control database: tenant registry + platform settings. Lives in the
// Vercel-integrated Neon project (DATABASE_URL). Generate migrations with
// `npm run db:generate:control` — never hand-edit drizzle/control/meta.
export default defineConfig({
  schema: "./src/lib/db/control-schema.ts",
  out: "./drizzle/control",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL || "postgresql://localhost:5432/boardagenda",
  },
});
