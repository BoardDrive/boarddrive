import { defineConfig } from "vitest/config";
import path from "node:path";

const here = import.meta.dirname;

/**
 * Tests cover pure logic wherever it lives: the LITE content layer — parser,
 * serializer, storage drivers, run against committed fixtures (see
 * docs/lite-plan.md §11) — and the decision functions elsewhere that decide
 * something consequential without touching I/O, such as which Google
 * credential a district's Drive traffic runs under.
 *
 * The rest of the app is I/O against Postgres and Drive and is still verified
 * with `npm run build` / `npm run lint`.
 */
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    // Redaction tests must not depend on whether this machine has downloaded
    // the name model (scripts/fetch-ner-model.mjs) — CI never has.
    env: { PII_BERT_DISABLED: "true" },
  },
  resolve: {
    alias: { "@": path.resolve(here, "src") },
  },
});
