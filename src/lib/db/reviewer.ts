import crypto from "node:crypto";
import pg from "pg";
import { parseKeyMaterial } from "./secret-box";
import { getTenantConnectionUri, toPoolerUri } from "./tenant-db";
import { getTenantById } from "@/lib/tenant";

/**
 * Read-only SQL against a district's database for the platform review tool.
 *
 * The boundary is Postgres, not this file. Queries run as `bd_reviewer`
 * (tenant migration 0048), a role granted nothing: it can read the system
 * catalogs and no row of district data. This module only gets a query to that
 * role safely, and it has to be the role the connection LOGS IN as.
 *
 * That last point is the whole design. `SET ROLE bd_reviewer` on the owner's
 * connection is not a boundary: any statement can undo it, including a plain
 * `SELECT set_config('role', 'neondb_owner', true)`, because a session may
 * always switch back to its own login role. So the reviewer gets its own
 * login, with a password derived from TENANT_DB_CRED_KEY (`reviewerPassword`),
 * and the owner's credentials never reach the connection a query runs on.
 *
 * On top of the role:
 * - each query is ONE statement, sent over the extended protocol, which
 *   Postgres refuses to run with more than one command in it;
 * - it runs inside BEGIN READ ONLY and is always rolled back;
 * - the role's own defaults are read-only and a 5s statement timeout, and the
 *   client gives up after QUERY_TIMEOUT_MS whatever the server does;
 * - results are cut to MAX_ROWS rows and MAX_RESULT_BYTES of JSON before they
 *   go anywhere.
 *
 * Deliberately NOT gated on the district's AI switch: a platform admin reviews
 * a district's schema whether or not its AI tools are on (decided 2026-11-13).
 * What may leave is decided by the role's privileges, which are none.
 */

export const REVIEWER_ROLE = "bd_reviewer";

/** Rows returned to the caller. More than this is cut, and flagged. */
export const MAX_ROWS = 200;

/** Ceiling on the serialized result, so one query cannot flood a prompt. */
export const MAX_RESULT_BYTES = 64 * 1024;

/** Longest query text accepted. */
export const MAX_SQL_CHARS = 20_000;

const CONNECT_TIMEOUT_MS = 10_000;

/** Client-side ceiling, above the role's 5s statement_timeout. */
const QUERY_TIMEOUT_MS = 15_000;

/** Domain-separates this derivation from every other use of the key. */
const PASSWORD_LABEL = "boarddrive/bd_reviewer/password/v1";

/**
 * The reviewer's password. Derived, never stored: every instance computes the
 * same value from the key, and rotating TENANT_DB_CRED_KEY changes it, after
 * which the first connection fails and `withReviewerClient` sets it again.
 *
 * It is the same in every district on purpose. Roles are cluster-wide, and
 * local tenants share one server, so a per-district password would have each
 * district overwrite the last one's. It protects a role that can read no row.
 */
export function reviewerPassword(key: Buffer): string {
  return crypto.createHmac("sha256", key).update(PASSWORD_LABEL).digest("base64url");
}

/**
 * The owner's connection string with the reviewer's credentials in place of
 * the owner's: same host, database and parameters (sslmode). Neon hosts go
 * through the pooler, as every runtime connection does.
 */
export function reviewerConnectionUri(ownerUri: string, password: string): string {
  const url = new URL(toPoolerUri(ownerUri));
  url.username = REVIEWER_ROLE;
  url.password = password;
  return url.toString();
}

export type ReviewSqlCheck = { ok: true; sql: string } | { ok: false; error: string };

/**
 * Shape checks only. Nothing here decides what a query may read; a check of
 * that kind belongs to the role, where it cannot be talked around.
 */
export function checkReviewSql(sql: unknown): ReviewSqlCheck {
  if (typeof sql !== "string") return { ok: false, error: "sql must be a string" };
  const trimmed = sql.trim();
  if (!trimmed) return { ok: false, error: "sql is empty" };
  if (trimmed.length > MAX_SQL_CHARS) {
    return { ok: false, error: `sql is longer than ${MAX_SQL_CHARS} characters` };
  }
  return { ok: true, sql: trimmed };
}

export type ReviewResult =
  | {
      ok: true;
      command: string;
      columns: string[];
      rows: unknown[][];
      /** Rows the statement produced or touched, before any cut. */
      rowCount: number;
      truncated: boolean;
    }
  | { ok: false; error: string; code?: string };

/** One value, made safe to serialize and short enough to show. */
export function jsonSafe(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Buffer.isBuffer(value)) return `<bytea ${value.length} bytes>`;
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, jsonSafe(v)])
    );
  }
  return value;
}

/** Cut a result to MAX_ROWS and MAX_RESULT_BYTES, flagging any cut. */
export function shapeResult(input: {
  command: string;
  columns: string[];
  rows: unknown[][];
  rowCount: number | null;
}): Extract<ReviewResult, { ok: true }> {
  const all = input.rows.map((r) => r.map(jsonSafe));
  let rows = all.slice(0, MAX_ROWS);
  let truncated = all.length > rows.length;

  const size = (rs: unknown[][]) =>
    Buffer.byteLength(JSON.stringify({ columns: input.columns, rows: rs }), "utf8");
  if (size(rows) > MAX_RESULT_BYTES) {
    truncated = true;
    // Halve until it fits, then add rows back one at a time.
    let n = rows.length;
    while (n > 0 && size(rows.slice(0, n)) > MAX_RESULT_BYTES) n = Math.floor(n / 2);
    while (n < rows.length && size(rows.slice(0, n + 1)) <= MAX_RESULT_BYTES) n++;
    rows = rows.slice(0, n);
  }

  return {
    ok: true,
    command: input.command,
    columns: input.columns,
    rows,
    rowCount: input.rowCount ?? all.length,
    truncated,
  };
}

interface PgError {
  code?: string;
  message?: string;
}

/**
 * Whether a connection failure means the reviewer's login needs setting: the
 * role is still NOLOGIN as the migration left it, or its password predates a
 * key rotation. Neon's proxy does not always pass the SQLSTATE through, hence
 * the message match.
 */
export function needsLoginRepair(err: unknown): boolean {
  const e = (err ?? {}) as PgError;
  if (e.code === "28P01" || e.code === "28000") return true;
  return /password authentication failed|not permitted to log in/i.test(e.message ?? "");
}

export class ReviewerNotProvisionedError extends Error {
  constructor() {
    super(
      `Role ${REVIEWER_ROLE} does not exist in this database. Tenant migration ` +
        `0048_reviewer_role has not been applied; run the fleet migration.`
    );
    this.name = "ReviewerNotProvisionedError";
  }
}

/**
 * Give the reviewer LOGIN and the derived password, as the owner.
 *
 * The password is in the statement text, so it can reach the server log or
 * pg_stat_statements. Both are readable only by roles that already own every
 * table, and the review tool's query-stats tool returns DML only.
 */
export async function ensureReviewerLogin(ownerUri: string, password: string): Promise<void> {
  const client = new pg.Client({
    connectionString: toPoolerUri(ownerUri),
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
    application_name: "boarddrive-review-setup",
  });
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query(
      `ALTER ROLE ${REVIEWER_ROLE} WITH LOGIN PASSWORD ${client.escapeLiteral(password)}`
    );
  } catch (err) {
    if ((err as PgError).code === "42704") throw new ReviewerNotProvisionedError();
    throw err;
  } finally {
    await client.end().catch(() => {});
  }
}

async function connectReviewer(uri: string): Promise<pg.Client> {
  const client = new pg.Client({
    connectionString: uri,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
    application_name: "boarddrive-review",
  });
  // An idle-connection error after a failed query must not crash the process.
  client.on("error", () => {});
  try {
    await client.connect();
  } catch (err) {
    await client.end().catch(() => {});
    throw err;
  }
  return client;
}

/**
 * Run one statement as the reviewer against the database the owner URI names.
 * Errors from the statement (permission denied, syntax, timeout) come back as
 * `{ ok: false }` — they are answers the model can learn from. Errors reaching
 * the database at all are thrown.
 */
export async function runReviewQuery(
  ownerUri: string,
  sql: unknown,
  key: Buffer = parseKeyMaterial(process.env.TENANT_DB_CRED_KEY ?? "", "TENANT_DB_CRED_KEY")
): Promise<ReviewResult> {
  const checked = checkReviewSql(sql);
  if (!checked.ok) return checked;

  const password = reviewerPassword(key);
  const uri = reviewerConnectionUri(ownerUri, password);

  let client: pg.Client;
  try {
    client = await connectReviewer(uri);
  } catch (err) {
    if (!needsLoginRepair(err)) throw err;
    await ensureReviewerLogin(ownerUri, password);
    client = await connectReviewer(uri);
  }

  try {
    await client.query("BEGIN READ ONLY");
    try {
      // `queryMode: "extended"` is what makes a second statement in the text
      // an error instead of a second statement. @types/pg does not declare it.
      const res = await client.query({
        text: checked.sql,
        values: [],
        rowMode: "array",
        queryMode: "extended",
      } as pg.QueryArrayConfig);
      return shapeResult({
        command: res.command,
        columns: res.fields.map((f) => f.name),
        rows: res.rows,
        rowCount: res.rowCount,
      });
    } catch (err) {
      const e = err as PgError;
      return { ok: false, error: e.message ?? String(err), code: e.code };
    }
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
}

/** `runReviewQuery` for a district, by id. */
export async function runTenantReviewQuery(tenantId: string, sql: unknown): Promise<ReviewResult> {
  const tenant = await getTenantById(tenantId);
  if (!tenant) throw new Error(`Unknown tenant: ${tenantId}`);
  return runReviewQuery(getTenantConnectionUri(tenant), sql);
}
