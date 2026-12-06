import { sql } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { runTenantReviewQuery } from "@/lib/db/reviewer";
import { listPlatformTenants } from "@/lib/platform/tenant-list";
import type { ToolAnswer } from "./github";

/**
 * The database half of the platform review tool.
 *
 * `run_sql` is the general tool and runs as `bd_reviewer` (src/lib/db/reviewer.ts),
 * a role Postgres refuses every table to, so it reads the catalog and no row.
 * The other three answer what that role cannot reach, and each runs a FIXED
 * query as the owner and returns only what it names:
 *
 * - `list_districts`: registry fields from the control DB. Never the
 *   connection string, Drive or storage credentials, or billing.
 * - `top_queries`: pg_stat_statements, cut to normalized DML (`isSafeStatement`).
 *   Other statements are dropped: `ALTER ROLE … PASSWORD '…'` and the like can
 *   keep their literals.
 * - `row_count`: an exact count of one table the catalog lists. A number.
 *
 * None of this is gated on a district's AI switch: what leaves is metadata, by
 * the role's privileges and these fixed shapes (decided 2026-11-13).
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A district id the model passed, checked against the registry. */
async function resolveDistrict(
  district: unknown
): Promise<{ ok: true; id: string; slug: string } | { ok: false; error: string }> {
  if (typeof district !== "string" || !district.trim()) {
    return { ok: false, error: "district is required (an id or slug from list_districts)" };
  }
  const ref = district.trim().toLowerCase();
  const { data } = await listPlatformTenants();
  const t = data.find((d) => (UUID_RE.test(ref) ? d.id.toLowerCase() === ref : d.slug === ref));
  if (!t) return { ok: false, error: `No district ${district}. Call list_districts.` };
  return { ok: true, id: t.id, slug: t.slug };
}

export async function listDistrictsTool(): Promise<ToolAnswer> {
  const { data, currentSchemaHash } = await listPlatformTenants();
  return {
    deploymentSchemaHash: currentSchemaHash,
    districts: data.map((t) => ({
      id: t.id,
      slug: t.slug,
      name: t.name,
      status: t.status,
      plan: t.plan,
      schemaCurrent: currentSchemaHash !== null && t.schemaHash === currentSchemaHash,
      lastMigratedAt: t.lastMigratedAt,
      lastMigrationError: t.lastMigrationError,
      createdAt: t.createdAt,
    })),
  };
}

export async function runSqlTool(args: { district: unknown; sql: unknown }): Promise<ToolAnswer> {
  const d = await resolveDistrict(args.district);
  if (!d.ok) return { error: d.error };
  const result = await runTenantReviewQuery(d.id, args.sql);
  return { district: d.slug, ...result };
}

/**
 * Whether a pg_stat_statements entry may be shown: normalized DML only, and
 * nothing with a quoted literal left in it. Postgres replaces constants in DML
 * with $n, so a quote means something unusual got through; drop it.
 */
export function isSafeStatement(query: string): boolean {
  const q = query.trim();
  if (!/^(select|insert|update|delete|with)\b/i.test(q)) return false;
  if (q.includes("'")) return false;
  // pg_stat_statements' own reads and other monitoring are noise.
  if (/\bpg_stat_statements\b/i.test(q)) return false;
  return true;
}

const TOP_QUERY_LIMIT = 20;
const MAX_QUERY_TEXT = 2_000;

export async function topQueriesTool(args: { district: unknown }): Promise<ToolAnswer> {
  const d = await resolveDistrict(args.district);
  if (!d.ok) return { error: d.error };
  const db = await getTenantDb(d.id);

  const ext = await db.execute<{ present: boolean }>(
    sql`SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements') AS present`
  );
  if (!ext.rows[0]?.present) {
    return {
      district: d.slug,
      error: "pg_stat_statements is not installed in this district's database.",
    };
  }

  // Over-fetch: the filter below drops statements, and the answer should still
  // hold up to TOP_QUERY_LIMIT of them.
  const res = await db.execute<{
    query: string;
    calls: string | number;
    total_ms: string | number;
    mean_ms: string | number;
    rows: string | number;
  }>(sql`
    SELECT query, calls, total_exec_time AS total_ms, mean_exec_time AS mean_ms, rows
    FROM pg_stat_statements
    WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
    ORDER BY total_exec_time DESC
    LIMIT ${TOP_QUERY_LIMIT * 5}
  `);
  const queries = res.rows
    .filter((r) => isSafeStatement(r.query))
    .slice(0, TOP_QUERY_LIMIT)
    .map((r) => ({
      query: r.query.length > MAX_QUERY_TEXT ? `${r.query.slice(0, MAX_QUERY_TEXT)}…` : r.query,
      calls: Number(r.calls),
      totalMs: Math.round(Number(r.total_ms)),
      meanMs: Math.round(Number(r.mean_ms) * 100) / 100,
      rows: Number(r.rows),
    }));
  return { district: d.slug, queries };
}

const TABLE_RE = /^[a-z_][a-z0-9_]{0,62}$/;

export async function rowCountTool(args: { district: unknown; table: unknown }): Promise<ToolAnswer> {
  if (typeof args.table !== "string" || !TABLE_RE.test(args.table)) {
    return { error: "table must be a table name in the public schema" };
  }
  const d = await resolveDistrict(args.district);
  if (!d.ok) return { error: d.error };
  const db = await getTenantDb(d.id);

  // Only a table the catalog lists; the name then goes in as an identifier.
  const exists = await db.execute<{ n: string | number }>(sql`
    SELECT count(*) AS n FROM pg_tables WHERE schemaname = 'public' AND tablename = ${args.table}
  `);
  if (Number(exists.rows[0]?.n ?? 0) === 0) {
    return { district: d.slug, error: `No table public.${args.table}` };
  }
  const res = await db.execute<{ n: string | number }>(
    sql`SELECT count(*) AS n FROM ${sql.identifier("public")}.${sql.identifier(args.table)}`
  );
  return { district: d.slug, table: args.table, rows: Number(res.rows[0]?.n ?? 0) };
}
