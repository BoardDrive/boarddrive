/**
 * A session-level Postgres advisory lock around a migration run.
 *
 * Drizzle's migrator is not safe to run twice at once against one database:
 * both runners read the latest applied `created_at`, both decide the same
 * migration is pending, and one fails with `already exists` (or they
 * deadlock). Several Vercel instances cold-start at the same time after a
 * deploy, and each used to run the fleet migrator, so this happened for real.
 * Taking the lock makes the second runner wait; when it gets in, the journal
 * shows nothing pending and it finishes as a no-op.
 *
 * The lock is held by a SESSION, so it must be taken and released on one
 * dedicated connection — not on a pool, which may hand the unlock to a
 * different backend. If the process dies the connection closes and Postgres
 * releases the lock, so a crash cannot wedge a database. It needs a direct
 * connection: a transaction-mode pooler does not keep sessions.
 */

export const MIGRATION_LOCK_NAME = "boarddrive:drizzle-migrations";

export interface LockClient {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

interface LockOptions {
  /** Give up waiting after this long. A held lock this long means a stuck run. */
  timeoutMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_MS = 500;

export async function withMigrationLock<T>(
  client: LockClient,
  fn: () => Promise<T>,
  opts: LockOptions = {}
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;

  // try-lock in a loop rather than a blocking pg_advisory_lock: a blocking
  // call has no timeout (lock_timeout does not cover advisory locks), so a
  // stuck holder would pin this serverless function until it is killed.
  const deadline = now() + timeoutMs;
  for (;;) {
    const res = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [MIGRATION_LOCK_NAME]);
    if (res.rows[0]?.locked === true) break;
    if (now() >= deadline) {
      throw new Error(`timed out after ${timeoutMs}ms waiting for another migration run to finish`);
    }
    await sleep(pollMs);
  }

  try {
    return await fn();
  } finally {
    // Ending the connection releases the lock anyway; this just frees it early.
    await client.query("SELECT pg_advisory_unlock(hashtext($1))", [MIGRATION_LOCK_NAME]).catch(() => {});
  }
}
