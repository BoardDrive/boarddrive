import type * as SentryNs from "@sentry/nextjs";
import { sharedSentryOptions } from "./options";

type Sentry = typeof SentryNs;

/**
 * Server (Node) error reporting, loaded on the first error rather than at
 * startup.
 *
 * Why lazy: `instrumentation.ts` register() runs in every function instance
 * (the proxy, every page, every API route), and Next awaits it before the
 * instance answers its first request. Loading `@sentry/nextjs` costs ~400 ms
 * of CPU on a fast machine (measured 2026-11-03), several times that on a
 * Vercel function, and nearly every cold instance never reports anything.
 *
 * What reaches Sentry is unchanged:
 *  - console.error. Most failures in this app are caught and logged —
 *    `console.error("[/api/x] failed:", err)` — and answered with a 500, so
 *    they never reach Sentry as uncaught errors. installLazyConsoleCapture()
 *    turns each call into an event exactly as Sentry's captureConsoleIntegration
 *    did (an Error argument is captured as the exception, otherwise the joined
 *    message with a synthetic stack; `arguments` extra; logger "console").
 *    Next's own process handlers log uncaught exceptions and unhandled
 *    rejections through console.error, so those arrive the same way.
 *  - onRequestError, via captureRequestErrorLazily().
 *
 * Order still matters: register() installs this BEFORE installSafeConsole(),
 * so the safe-console wrapper sits outside this one and the arguments that
 * reach Sentry are already sanitized (a failed query arrives as its value-free
 * summary). Every event still goes through scrub.ts (options.ts).
 *
 * No DSN, no reporting, and then nothing is loaded or wrapped at all.
 */

let loading: Promise<Sentry | null> | null = null;
let originalError: ((...args: unknown[]) => void) | null = null;

function sentryEnabled(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SENTRY_DSN);
}

/** The initialised SDK, loading it on first call; null when reporting is off or it failed to load. */
export function ensureSentry(): Promise<Sentry | null> {
  if (!sentryEnabled()) return Promise.resolve(null);
  loading ??= import("@sentry/nextjs")
    .then((S) => {
      S.init({
        ...sharedSentryOptions(),
        // Both exist for tracing, which is deliberately off (options.ts). The
        // OpenTelemetry setup is what logged "SentryPropagator: Injecting trace
        // data…" on every request, and the runtime injection hooks run every
        // module loaded afterwards through a transformer.
        enableOpenTelemetrySetup: false,
        enableRuntimeChannelInjection: false,
        // No captureConsoleIntegration: it would hook console.error now, from
        // OUTSIDE the safe-console wrapper, and see unsanitized arguments.
        // installLazyConsoleCapture() below does its job from inside.
      });
      return S;
    })
    .catch((err) => {
      loading = null; // a later error may retry
      // The unwrapped console, so this cannot feed back into the capture hook.
      (originalError ?? console.warn)("[sentry] failed to load; event not reported:", err);
      return null;
    });
  return loading;
}

/** Keep a serverless instance alive until `p` settles, when there is a request to extend. */
function keepAlive(p: Promise<unknown>): void {
  import("@vercel/functions")
    .then(({ waitUntil }) => waitUntil(p))
    .catch(() => {
      // Not on Vercel, or no request context: the promise runs on regardless.
    });
}

/** Sentry's safeJoin: String() each argument, joined by spaces. */
function safeJoin(args: unknown[]): string {
  return args
    .map((a) => {
      try {
        return String(a);
      } catch {
        return "[value cannot be serialized]";
      }
    })
    .join(" ");
}

function report(args: unknown[], syntheticException: Error): void {
  const sent = ensureSentry().then(async (S) => {
    if (!S) return;
    S.withScope((scope) => {
      scope.setLevel("error");
      scope.setExtra("arguments", args);
      scope.addEventProcessor((event) => {
        event.logger = "console";
        for (const ex of event.exception?.values ?? []) {
          ex.mechanism = { handled: true, type: "auto.core.capture_console", ...ex.mechanism };
        }
        return event;
      });
      const error = args.find((a): a is Error => a instanceof Error);
      if (error) S.captureException(error);
      else scope.captureMessage(safeJoin(args), "error", { syntheticException });
    });
    // Send before the instance can be frozen; keepAlive() holds it open for this.
    await S.flush(2000);
  });
  keepAlive(sent);
}

/**
 * Wrap console.error so each call is reported to Sentry, loading the SDK on the
 * first one. Call before installSafeConsole() (see above). Idempotent.
 */
export function installLazyConsoleCapture(): void {
  if (!sentryEnabled() || originalError) return;
  const inner = console.error;
  originalError = inner;
  console.error = function captureToSentry(...args: unknown[]) {
    // Created here so a message event's stack points at the caller, as
    // captureConsoleIntegration's synthetic exception did.
    report(args, new Error());
    return inner.apply(console, args);
  };
}

/** onRequestError, without loading the SDK until a request actually errors. */
export async function captureRequestErrorLazily(
  ...args: Parameters<Sentry["captureRequestError"]>
): Promise<void> {
  const S = await ensureSentry();
  if (!S) return;
  await S.captureRequestError(...args);
}
