import * as Sentry from "@sentry/nextjs";
import { sharedSentryOptions } from "@/lib/sentry/options";

// Browser init. Uncaught errors and unhandled rejections are reported; console
// output is not (client components log freely, and some of it is agenda text).
// Events go to /monitoring on our own origin (tunnelRoute in next.config.ts),
// so the CSP needs no Sentry host. Options and their reasons: src/lib/sentry/options.ts.
Sentry.init(sharedSentryOptions());

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
