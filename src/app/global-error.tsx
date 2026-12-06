"use client";

import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";

/**
 * Last-resort boundary for errors thrown in the root layout itself. It
 * replaces the layout, so it renders its own <html> and cannot rely on the
 * app's stylesheet. Reports to Sentry, which no other boundary would see.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", padding: "2.5rem 1.5rem", maxWidth: "40rem", margin: "0 auto" }}>
        <h1 style={{ fontSize: "1.25rem", fontWeight: 600 }}>Something went wrong</h1>
        <p style={{ marginTop: "0.75rem" }}>The page could not be loaded. Please try again.</p>
        <button
          type="button"
          onClick={() => reset()}
          style={{ marginTop: "1.25rem", padding: "0.5rem 1rem", border: "1px solid currentColor", borderRadius: "0.375rem", background: "transparent", cursor: "pointer" }}
        >
          Try again
        </button>
      </body>
    </html>
  );
}
