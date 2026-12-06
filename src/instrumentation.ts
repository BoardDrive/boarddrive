import type * as SentryNs from "@sentry/nextjs";

// Uncaught errors in route handlers, server components and server actions.
// Loads the Sentry SDK only when one actually happens (src/lib/sentry/server.ts):
// a static import here made every cold function instance, the proxy included,
// load it before its first byte. A no-op with no DSN, and on the edge runtime,
// where nothing initialises Sentry (as before).
export async function onRequestError(
  ...args: Parameters<typeof SentryNs.captureRequestError>
): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { captureRequestErrorLazily } = await import("./lib/sentry/server");
  await captureRequestErrorLazily(...args);
}

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Cold-start timing (src/lib/cold-start.ts): `at` here is how long Node and
  // Next took to boot before any of our code ran.
  const { coldMark } = await import("./lib/cold-start");
  coldMark("register:start");

  // Error reporting (src/lib/sentry/server.ts): a console.error hook that loads
  // Sentry on the first error. Before installSafeConsole on purpose: the safe
  // wrapper must sit outside this hook so Sentry only ever sees sanitized
  // arguments.
  const { installLazyConsoleCapture } = await import("./lib/sentry/server");
  installLazyConsoleCapture();

  // Before anything can log: a failed query's error message carries the bound
  // values, so console.error/warn get a filter that summarises those errors
  // (src/lib/log-safe.ts). Awaited, and first, so a boot-time failure is covered.
  const { installSafeConsole } = await import("./lib/log-safe");
  installSafeConsole();

  // No Neon pre-connect here. One was tried (Dec 2026): a credential-less
  // HEAD to Neon's HTTP query endpoint from register(), to open the TLS
  // connection while the route loaded. In production the first control
  // query on every cold instance then failed (DrizzleQueryError), and in the
  // proxy that failed the request. Reverted; do not retry it without first
  // reproducing why the pooled connection it left behind broke the next
  // query.

  // Control-DB migrations deliberately do NOT run here.
  //
  // `npm run build` runs `tsx src/lib/db/migrate-control.ts` before `next build`,
  // which is the deploy-time gate — on Vercel that completes before the
  // deployment ever serves traffic. Running the same migrator again from
  // `register()` bought nothing and cost a great deal: Next awaits `register()`
  // before the first request, so every cold start paid a fresh Neon WebSocket
  // handshake plus several round trips (CREATE SCHEMA, create the journal
  // table, read it back, verify hashes) before returning a single byte.
  //
  // In production it was not merely slow, it was failing — a month of
  // `[instrumentation] Migration failed: CREATE SCHEMA IF NOT EXISTS "drizzle"`
  // caused by `read ECONNRESET` against the Neon endpoint, on user-facing
  // routes (/archive, /meetings/[id]). A statement guarded by IF NOT EXISTS
  // cannot fail on "already exists"; the connection was being reset underneath
  // it. Removing the redundant pass removes that failure mode from the request
  // path entirely.
  //
  // The Docker image that once relied on boot-time migration is gone, so the
  // build script is now the only path that needs to apply them.

  // Tenant fleet migration: on Vercel, the build's job alone.
  //
  // `npm run build` applies it (src/lib/db/migrate-tenant-fleet.ts, before
  // `next build`), and on Vercel the build completes before the deployment
  // serves a request. A production build there that cannot run it (no
  // TENANT_DB_CRED_KEY) or that fails it fails the deploy, so a Vercel
  // deployment never serves past an unmigrated fleet.
  //
  // It used to run here too, as a fallback, in every function instance: the
  // proxy, every page and every API route. Importing the migrator and checking
  // the stamp cost ~0.5 s of CPU per cold instance (measured 2026-11-03), running
  // alongside that instance's first request, on every cold start, to find the
  // fleet current. It was also the path that went wrong on 2026-10-27: an
  // instance took the fleet lease, was frozen when its request finished, and
  // migrated nothing.
  //
  // Off Vercel (self-hosted, or a deployment that does not build through npm)
  // nothing else guarantees the migration, so the fallback stays. It is not
  // awaited: a wedged fleet must not show up as page latency (a failed tenant
  // leaves the stamp behind, so every boot retries the whole fleet).
  // "Run migrations" on /platform/tenants re-runs it on demand anywhere.
  if (!process.env.VERCEL) {
    void import("./lib/db/migrate-fleet")
      .then(({ migrateTenantFleet }) => migrateTenantFleet())
      .catch((err) => {
        console.error("[instrumentation] Tenant fleet migration failed:", err);
      });
  }
  // Self-hosted workflow world. On Vercel the Vercel world is picked up with no
  // configuration; anywhere else the app names its own via
  // WORKFLOW_TARGET_WORLD (docs/self-hosting.md uses @workflow/world-postgres).
  // That world is a long-lived worker that polls Postgres for queued steps, so
  // it must be started on boot — nothing else starts it. Not awaited past
  // start(): a failure is logged, and the app still serves pages.
  if (process.env.WORKFLOW_TARGET_WORLD && !process.env.VERCEL) {
    try {
      const { getWorld } = await import("workflow/runtime");
      await getWorld().start?.();
    } catch (err) {
      console.error("[instrumentation] Workflow world failed to start:", err);
    }
  }
  coldMark("register:end");
}
