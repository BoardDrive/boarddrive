import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Drizzle's migrator decides what to apply by comparing each journal entry's
 * `when` (folderMillis) to MAX(created_at) in __drizzle_migrations. Any entry
 * whose `when` is <= the latest applied row is silently skipped — no error,
 * no warning. This bites us repeatedly when journal entries land with a wrong
 * year (e.g. AI-generated migrations using stale current-date assumptions).
 *
 * This check loudly fails if any journal entry's SQL hash is not present in
 * __drizzle_migrations after migration. Hash is the source of truth — every
 * row in the table records the SHA256 of the SQL that was applied.
 */
export async function verifyMigrations(
  query: (sql: string) => Promise<{ rows: { hash: string }[] }>,
  migrationsFolder: string
): Promise<void> {
  const journalPath = path.join(migrationsFolder, "meta/_journal.json");
  const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as {
    entries: { idx: number; when: number; tag: string }[];
  };

/**
 * Earlier revisions of a migration whose SQL was rewritten WITHOUT changing
 * the schema it produces, keyed by tag.
 *
 * A database records the SHA256 of the SQL text it applied. Edit that file and
 * every database that already ran the old text starts failing this check —
 * even though its schema is exactly right. That is not hypothetical: the LITE
 * migrations below were rewritten to be idempotent (`ADD VALUE IF NOT EXISTS`)
 * to unbreak a deploy whose control DB had the enum but no migration row, and
 * doing so immediately broke a DIFFERENT deploy whose control DB had recorded
 * the original text.
 *
 * Listing the superseded hash lets both states pass. It is deliberately an
 * explicit allowlist and not a general escape hatch: adding an entry is a
 * claim that the two texts leave the database in the same state, which is only
 * true for a rewrite that is purely defensive. A migration that actually
 * changes what it does needs a NEW migration, not an entry here.
 */
const SUPERSEDED_HASHES: Record<string, string[]> = {
  // Pre-idempotency text, applied by deploys made before the rewrite.
  "0002_ambitious_zodiak": [
    "131575761c74fed72040b904097092e32c6ce04f214513c4b9380b16321fbc1b",
  ],
  "0003_brave_vermin": [
    "242958142ad59564a80ef09030949579763165ce0b3e27c200a1aeb854c26147",
  ],
  "0004_tough_wither": [
    "d84c95f28da74f251aa0095facb2d0fa834342e3b9c54e8d4091b13148e766ee",
  ],
};

  // Hash BOTH the file as-is and with CRLF folded to LF, and treat the entry
  // as applied if either matches.
  //
  // Drizzle stores the SHA256 of the SQL text it read at apply time, so the
  // recorded hash depends on the line endings of the checkout that applied it.
  // A repo with no `.gitattributes` hands Windows a CRLF working tree (git's
  // autocrlf default), so a migration applied from CI or a Unix machine — LF —
  // hashes differently on a Windows developer's clone and this check reports
  // it as never applied. It is a real trap: the message then blames the
  // journal `when` value and sends you to bump a timestamp that is fine.
  //
  // Checking both directions fixes it whichever way round the mismatch runs,
  // and `.gitattributes` now pins `*.sql` to LF so new clones stop diverging.
  const digest = (text: string) =>
    crypto.createHash("sha256").update(text).digest("hex");

  const expected = journal.entries.map((e) => {
    const sql = fs.readFileSync(path.join(migrationsFolder, `${e.tag}.sql`), "utf8");
    return {
      tag: e.tag,
      when: e.when,
      hashes: [
        digest(sql),
        digest(sql.replace(/\r\n/g, "\n")),
        ...(SUPERSEDED_HASHES[e.tag] ?? []),
      ],
    };
  });

  const { rows } = await query(`SELECT hash FROM drizzle.__drizzle_migrations`);
  const applied = new Set(rows.map((r) => r.hash));

  const missing = expected.filter((e) => !e.hashes.some((h) => applied.has(h)));
  if (missing.length > 0) {
    const max = await query(
      `SELECT COALESCE(MAX(created_at), 0)::text AS max FROM drizzle.__drizzle_migrations`
    );
    const maxCreatedAt = Number((max.rows[0] as unknown as { max: string }).max);
    const lines = missing.map(
      (m) => `  - ${m.tag} (when=${m.when}, max applied created_at=${maxCreatedAt})`
    );
    // Two different causes, and the fixes are opposites — so name both rather
    // than assuming. A `when` at or below the max means drizzle skipped an
    // entry it should have run. A `when` ABOVE the max means the entry ran and
    // was recorded, but under different SQL text than the file now holds.
    const skipped = missing.filter((m) => m.when <= maxCreatedAt);
    const rewritten = missing.filter((m) => m.when > maxCreatedAt);
    const advice = [
      skipped.length > 0
        ? `Ordering: ${skipped.map((m) => m.tag).join(", ")} have a "when" <= ` +
          `MAX(created_at) (${maxCreatedAt}), so drizzle silently skipped them. ` +
          `Bump those "when" values in meta/_journal.json above ${maxCreatedAt}.`
        : null,
      rewritten.length > 0
        ? `Content: ${rewritten.map((m) => m.tag).join(", ")} have a "when" ` +
          `ABOVE the max, so they were applied — their .sql text has changed ` +
          `since. Do NOT bump the timestamp. Either add the previously applied ` +
          `hash to SUPERSEDED_HASHES in this file (only if the rewrite cannot ` +
          `change the resulting schema), or run \`npm run db:repair --hash-only\` ` +
          `against this database to re-record it.`
        : null,
    ]
      .filter(Boolean)
      .join("\n\n");
    throw new Error(
      `Migration journal entries not applied to DB:\n${lines.join("\n")}\n\n${advice}`
    );
  }
}
