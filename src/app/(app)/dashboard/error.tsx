"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import * as Sentry from "@sentry/nextjs";

/**
 * Replaces the retry UI the old client loader owned.
 *
 * When the dashboard fetched on the client, a failed request set local state
 * and rendered "Couldn't load the dashboard / Try again". Fetching on the
 * server means a failure throws instead, and without a boundary here that
 * surfaces as the framework's generic error page — a worse experience than
 * what it replaced, on a page whose most likely failure is a cold Neon compute
 * refusing one connection.
 *
 * Retrying refreshes the route and resets the boundary in one transition (the
 * pattern Next documents for server-component errors), which is also what
 * gives the button something to show while the server component re-runs.
 */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
  const [retrying, startRetry] = useTransition();
  const [retried, setRetried] = useState(false);

  useEffect(() => {
    console.error("[/dashboard] render failed:", error);
    // This boundary runs in the browser, so the line above never reaches the
    // server logs; report it directly.
    Sentry.captureException(error);
  }, [error]);

  return (
    <div className="max-w-5xl mx-auto px-6 py-10">
      <p style={{ color: "var(--text-muted)" }}>
        {retried && !retrying
          ? "Still couldn\u2019t load the dashboard. Check your connection and try again."
          : "Couldn\u2019t load the dashboard. Check your connection and try again."}
      </p>
      <button
        type="button"
        onClick={() => {
          setRetried(true);
          startRetry(() => {
            router.refresh();
            reset();
          });
        }}
        disabled={retrying}
        aria-busy={retrying}
        className="mt-2 inline-flex items-center gap-1.5 text-sm disabled:opacity-60"
        style={{ color: "var(--primary-500)" }}
      >
        {retrying && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
        {retrying ? "Retrying…" : "Try again"}
      </button>
    </div>
  );
}
