/**
 * Service-worker helpers.
 *
 * The app no longer uses a service worker (public/sw.js now removes itself).
 * What remains is clearing, on sign-out, any attachment cache an older worker
 * left behind, and a small paint-timing helper.
 */

/** The cache older workers filled with prefetched attachments. */
const LEGACY_ATTACHMENT_CACHE_PREFIX = "bd-attachments-v";

/** Drop any attachment cache an older worker left, on sign-out, so a later visitor cannot replay private files. */
export async function clearAttachmentServiceWorkerCache(): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith(LEGACY_ATTACHMENT_CACHE_PREFIX))
          .map((k) => caches.delete(k))
      );
    }
    const regs = await navigator.serviceWorker?.getRegistrations?.();
    for (const reg of regs ?? []) {
      reg.active?.postMessage({ type: "CLEAR_CACHE" });
    }
  } catch {
    // Sign-out must proceed even if Cache Storage is unavailable.
  }
}

export function afterFirstPaint(fn: () => void): void {
  if (typeof window === "undefined") return;
  requestAnimationFrame(() => requestAnimationFrame(fn));
}
