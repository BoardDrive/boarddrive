import ThinkingLogo from "@/components/thinking-logo";

/**
 * The very first thing a visitor sees on a cold page load: the bouncing logo
 * over a sweeping loader bar, centred on an empty page.
 *
 * It can only paint as early as the proxy lets the first byte go. The proxy
 * reads the session from the cookie without a database round trip (see
 * src/lib/proxy-session.ts), so a returning visitor whose district database has
 * suspended sees this while it wakes, instead of a blank tab.
 *
 * Everything else in this app that shows a loading state sits BELOW the root
 * layout, so on an initial document load none of them can appear: the browser
 * is still waiting for the first byte, and the first byte does not arrive until
 * the root layout has resolved. That was the blank 3-5 seconds after typing
 * /{slug} and pressing enter, and the reason this fallback exists. It is the
 * Suspense fallback for the root layout's own data (see src/app/layout.tsx),
 * which lets the shell flush immediately while the session, the district's
 * branding and its capability toggles are still in flight.
 *
 * Two rules follow from where it sits:
 *
 *   1. It renders with NO tenant data — no district name, no logo, no brand
 *      colors — so the swap to the real chrome reads as the page arriving, not
 *      as a color correcting itself. The mark is BoardDrive's own, in its own
 *      navy, on whatever the page background is.
 *   2. It must stay cheap and dependency-free. It is a server component with
 *      no client code, and the SVG is a 3 KB static file fetched at high
 *      priority.
 *
 * It used to be a route-shaped skeleton (sidebar, mobile header, and a
 * dashboard/archive/editor body chosen from x-route-path), built so the swap to
 * the real page held its shape. That needed the proxy's route header and a
 * skeleton per route; a single centred mark needs neither, and is the same on
 * every page.
 *
 * It renders with no app chrome on every route, /signup and the other
 * chrome-free routes included, so there is no sidebar to flash on the way in.
 * A page must never render as nothing: if <AppShell> is slow (a cold database)
 * or throws, this is all there is.
 */
export function AppBootLoader({
  fill = "screen",
}: {
  /**
   * "screen" (default): the whole viewport, as the root layout's fallback.
   * "container": the parent's height instead — for a panel inside a page,
   * like the immersive viewer's reading pane, so the same mark shows there.
   * "viewport": fixed over the whole viewport, wherever it is mounted. For a
   * page that takes over from this screen on a cold load while the app chrome
   * appears around it (DelayedLoader): centred on the viewport rather than on
   * the content column, the mark stays exactly where it already was instead of
   * jumping right and losing its wordmark as the sidebar arrives.
   */
  fill?: "screen" | "container" | "viewport";
} = {}) {
  const fillClass =
    fill === "screen"
      ? "min-h-screen"
      : fill === "viewport"
        ? "pointer-events-none fixed inset-0"
        : "h-full";
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading"
      className={`${fillClass} flex items-center justify-center px-4`}
    >
      <span className="sr-only">Loading…</span>
      {/* Keep in step with public/boot-loader.html, the service worker's copy
          of this screen: same mark, wordmark, bar, sizes and spacing. */}
      <div className="flex flex-col items-center">
        {/* bootAsset: the same URLs the service worker's loader page shows
            (public/sw.js BOOT_ASSETS), so the hand-off reuses the images
            already on screen instead of downloading them again. */}
        <ThinkingLogo kind="bounce" size={96} label="Loading" priority bootAsset />
        {/* The text alone: the bouncing folder above is the icon. Plain <img>:
            a static, already-sized asset /_next/image would add nothing to. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {/* alt="": decorative — the status above already says "Loading".
            With alt text, a wordmark still downloading drew a broken-image
            box with "BoardDrive" in it. */}
        <img
          src="/boarddrive-wordmark-text.svg?boot=1"
          alt=""
          width={160}
          height={15}
          fetchPriority="high"
          draggable={false}
          className="mt-3 block h-auto w-[160px]"
        />
        {/* Indeterminate: nothing here knows how far along the load is, so the
            bar sweeps rather than pretending to a percentage. Pure CSS
            (.boot-loader-bar in globals.css) — this component ships no JS. */}
        <div className="boot-loader-bar mt-5" aria-hidden="true">
          <div className="boot-loader-bar__fill" />
        </div>
      </div>
    </div>
  );
}
