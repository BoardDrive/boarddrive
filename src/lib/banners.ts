/**
 * The top-of-page banners, and the space they take.
 *
 * They sit in normal document flow, so they push the page content down. The
 * app's chrome does NOT flow — the sidebar, the mobile header and the docked
 * panels are all `position: fixed`, anchored to the viewport — so without help
 * they would slide underneath a banner and cover it (or be covered by it).
 * `--banner-offset` is that help: AppShell publishes the total height on
 * `:root`, and every top-anchored fixed element adds it to its own `top` and
 * subtracts it from its height. It is `0px` for essentially every session,
 * which is why the chrome can reference it unconditionally.
 *
 * The heights are declared here rather than measured because the offset has to
 * be known server-side, before paint — a measured value would land a frame late
 * and jump the whole layout. The banners set these exact heights on themselves,
 * so the constant is enforced rather than guessed.
 */

/** Height of the "PREVIEW" strip on Vercel preview deployments. */
export const PREVIEW_BANNER_HEIGHT = 24;

/** Height of the red impersonation banner. */
export const IMPERSONATION_BANNER_HEIGHT = 40;

/**
 * Height of the /demo strip (badge + one line of copy + actions). Single row;
 * long copy truncates rather than wrapping so the offset stays honest.
 */
export const DEMO_BANNER_HEIGHT = 48;

/** True on a Vercel preview deployment, where PreviewBanner renders. */
export function isPreviewEnv(): boolean {
  return process.env.NEXT_PUBLIC_VERCEL_ENV === "preview";
}

/** Total height the fixed chrome has to clear, in px. */
export function bannerOffset({
  impersonating,
  demo = false,
}: {
  impersonating: boolean;
  demo?: boolean;
}): number {
  return (
    (isPreviewEnv() ? PREVIEW_BANNER_HEIGHT : 0) +
    (impersonating ? IMPERSONATION_BANNER_HEIGHT : 0) +
    (demo ? DEMO_BANNER_HEIGHT : 0)
  );
}
