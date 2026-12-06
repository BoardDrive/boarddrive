/**
 * Where a cold function instance spends its first request.
 *
 * Each mark is logged at most ONCE per instance (per process), so a warm
 * request logs nothing and a cold one logs a handful of lines. Search the
 * runtime logs for `"event":"cold-start"`; Vercel attaches the request path
 * and id to each line, which is how the marks of one cold request are grouped.
 *
 * Every line carries two clocks, both measured from the start of the Node
 * process (performance.timeOrigin), so the gaps between marks are the phases:
 *   at     — wall-clock ms since the process started
 *   cpuMs  — CPU ms the process has used so far (user + system)
 * A gap where `at` grows and `cpuMs` grows with it is CPU work (module
 * loading); a gap where only `at` grows is waiting (network, a database
 * waking up).
 *
 * The marks:
 *   register:start / register:end   — instrumentation.ts. `at` on start is
 *                                     Node + Next boot before any of our code.
 *   proxy:first-request             — the proxy's first request.
 *   app:first-code                  — first of our code in a page or API
 *                                     request. The gap from register:end is
 *                                     mostly loading that route's modules.
 *   db:<pool>:first-query / second-query — duration (`ms`) of this instance's
 *                                     first two queries on that pool. A slow
 *                                     first and fast second is connection
 *                                     setup; a first query of a second or more
 *                                     points at a Neon compute waking up.
 *
 * Logs no data: no SQL, no parameters, no user, no district.
 */

// On globalThis, not module scope: the proxy and the app routes are separate
// bundles with their own copy of this module, and where they share a process
// (`next start`) each would otherwise report its own "first".
const SEEN_KEY = Symbol.for("boarddrive.coldStartMarks");
const seen: Set<string> = ((globalThis as Record<symbol, unknown>)[SEEN_KEY] as Set<string>) ??
  ((globalThis as Record<symbol, unknown>)[SEEN_KEY] = new Set<string>());
const MAX_MARKS = 32;

function enabled(): boolean {
  return (
    !process.env.VITEST &&
    process.env.COLD_START_LOG !== "0" &&
    // `next build` renders pages too; those are not cold starts.
    process.env.NEXT_PHASE !== "phase-production-build"
  );
}

function cpuMs(): number {
  const { user, system } = process.cpuUsage();
  return Math.round((user + system) / 1000);
}

export function coldMark(mark: string, detail?: Record<string, string | number | boolean>): void {
  if (!enabled() || seen.has(mark) || seen.size >= MAX_MARKS) return;
  seen.add(mark);
  console.log(
    JSON.stringify({
      event: "cold-start",
      mark,
      at: Math.round(performance.now()),
      cpuMs: cpuMs(),
      ...detail,
    })
  );
}

/**
 * Time this instance's first two queries on a pool. `label` names the pool
 * ("control", "tenant"); every tenant pool shares one label, so it is the
 * instance's first tenant query, whichever district that was.
 */
export function timeFirstQueries(
  pool: { query: (...args: unknown[]) => Promise<unknown> },
  label: string
): void {
  if (!enabled()) return;
  const original = pool.query.bind(pool);
  pool.query = async (...args: unknown[]) => {
    const first = !seen.has(`db:${label}:first-query`);
    const second = !first && !seen.has(`db:${label}:second-query`);
    if (!first && !second) return original(...args);
    const start = performance.now();
    let ok = true;
    try {
      return await original(...args);
    } catch (err) {
      ok = false;
      throw err;
    } finally {
      coldMark(`db:${label}:${first ? "first" : "second"}-query`, {
        ms: Math.round(performance.now() - start),
        ok,
      });
    }
  };
}
