/**
 * Sentry options shared by the server, edge and browser inits.
 *
 * Error reporting only. Deliberately off:
 *  - Session Replay — it records the screen, and the screen is agendas,
 *    closed-session items and the names in them. No replay integration is
 *    added anywhere, and both sample rates are pinned to 0 so adding one later
 *    still records nothing until someone changes these on purpose.
 *  - Tracing — spans carry URLs and SQL; we want errors, not performance data.
 *    `tracesSampleRate` is left unset rather than 0: Sentry treats any value,
 *    0 included, as tracing configured and keeps the tracing code in the
 *    browser bundle. next.config.ts also strips it (bundleSizeOptimizations).
 *  - Sentry Logs — errors arrive as events (captureConsole), not as log lines.
 *
 * No DSN, no reporting: local dev and any deployment without
 * NEXT_PUBLIC_SENTRY_DSN send nothing.
 */
import type { ErrorEvent } from "@sentry/nextjs";
import { isNodeProcessWarning, scrubBreadcrumb, scrubEvent } from "./scrub";

export function sharedSentryOptions() {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  return {
    dsn,
    enabled: Boolean(dsn),
    environment: process.env.NEXT_PUBLIC_VERCEL_ENV ?? process.env.NODE_ENV,
    sendDefaultPii: false,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    enableLogs: false,
    beforeSend: (event: ErrorEvent) => (isNodeProcessWarning(event) ? null : scrubEvent(event)),
    beforeBreadcrumb: scrubBreadcrumb,
  };
}
