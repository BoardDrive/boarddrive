/**
 * The document every root layout renders. There are two root layouts:
 * src/app/(app)/layout.tsx (every route the proxy fronts) and
 * src/app/[tenant]/layout.tsx (district pages served WITHOUT the proxy, whose
 * district comes from the URL via next/root-params). Both render this.
 *
 * Root layout — deliberately thin, so the browser gets something to paint
 * before any database round trip has finished.
 *
 * This file resolves ONE thing: the tenant context, which on any /{slug}/...
 * URL is a signature check over headers the proxy already set — no I/O. It is
 * renders. Everything else the chrome needs (session, district name, brand
 * colors, capability toggles) lives in <AppShell>, behind a Suspense boundary.
 *
 * Why the split: the root layout renders ABOVE every route's `loading.tsx`, so
 * for as long as it awaits, nothing at all reaches the browser — not the
 * skeletons, not even <html>. Six settings reads and a session lookup sat in
 * that position, which is why typing /{slug} and pressing enter left the window
 * blank for seconds. Now the shell flushes immediately with a boot loader and
 * the real chrome streams in behind it.
 */
import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import "./globals.css";
import { getTenantContext } from "@/lib/tenant";
import { AppBootLoader } from "@/components/app-boot-loader";
import AppShell from "./app-shell";
import AnalyticsMount from '@/components/analytics-mount';
import WebVitalsReporter from "@/components/web-vitals-reporter";
import BootParamCleanup from "@/components/boot-param-cleanup";
import { inter, manrope } from "./fonts";
import { EARLY_EDITOR_FETCH_SCRIPT } from "@/lib/early-editor-fetch";

export const rootMetadata: Metadata = {
  title: "BoardDrive — School Board Agenda Manager",
  description: "Manage school board meeting agendas with Google Drive integration",
};

export const rootViewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

/**
 * Reads the tenant context, then renders the app shell.
 *
 * It sits INSIDE the Suspense boundary below, not in the layout itself: with
 * Cache Components, a layout that reads request headers before its Suspense
 * makes the whole route request-bound, so no static shell can be prerendered.
 * Here the layout reads nothing per request, and its prerendered shell — the
 * document plus AppBootLoader, which by design carries no district data — is
 * the same for every district and can be served before any of this runs.
 *
 * On a slugged URL this is a pure HMAC check over the proxy's headers. The
 * paths where it still reaches the control DB (single-tenant's default-tenant
 * fallback, unslugged multi-tenant /login) are cached.
 */
async function TenantAppShell({ children }: { children: React.ReactNode }) {
  // Everything below is per request: the tenant, the session, the district's
  // settings, and the page itself. connection() keeps all of it out of every
  // prerender — the build-time one, whose shell is just the boot loader, and
  // the request-time one Next runs for prefetches, which sees cookies but
  // refuses the clocks and random ids auth and the caches use.
  await connection();
  const tenantCtx = await getTenantContext().catch(
    () => ({ id: null, plan: "DEFAULT" as const, slug: null })
  );
  return <AppShell tenantCtx={tenantCtx}>{children}</AppShell>;
}

export function RootDocument({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // The font variables must land on <html>, not <body>. `--font-body` and
    // `--font-display` are declared on `:root` in globals.css, and a custom
    // property's var() substitution resolves on the element that declares it —
    // so with `--font-inter` only present on <body>, `--font-body` computed to
    // the guaranteed-invalid value on :root, inherited down as invalid, and
    // every `font-family: var(--font-body)` in the app fell back to the system
    // stack. Inter and Manrope were loaded but never actually applied.
    <html lang="en" className={`${manrope.variable} ${inter.variable}`}>
      <body className="antialiased">
        {/* First thing in the body, so it runs before anything streams: on an
            editor URL it sends the editor's data request now instead of after
            the chrome has arrived and hydrated. See early-editor-fetch.ts. */}
        <script dangerouslySetInnerHTML={{ __html: EARLY_EDITOR_FETCH_SCRIPT }} />
        <Suspense fallback={<AppBootLoader />}>
          <TenantAppShell>{children}</TenantAppShell>
        </Suspense>
        <AnalyticsMount />
        <WebVitalsReporter />
        <BootParamCleanup />
      </body>
    </html>
  );
}
