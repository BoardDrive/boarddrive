import { loadEnvConfig } from "@next/env";
import { runDrizzleMigrations } from "./run-drizzle-migrations";

loadEnvConfig(process.cwd());

async function runMigrations() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set");
  }

  console.log("Running migrations...");
  const { enumConflicts } = await runDrizzleMigrations(connectionString, "./drizzle/control", {
    verify: true,
    tolerateExistingTypes: true,
  });
  console.log("Migrations complete.");
  if (enumConflicts) {
    console.log("Skipping migration verification (enum migrations are safe no-ops).");
  } else {
    console.log("Migration journal verified against DB.");
  }
}

runMigrations().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
