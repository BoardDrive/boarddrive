/**
 * Whether this is an iOS device — including the cases that do not say so.
 *
 * Every browser on iOS is WebKit, so they all share Safari's limits. The
 * document viewer (src/components/pdf-viewer.tsx) renders PDFs with pdf.js on
 * every platform and uses this answer to cap canvas memory, which iOS Safari
 * enforces by killing the tab.
 *
 * The UA alone is not enough. iPadOS 13+ ships a Mac desktop UA by default, and
 * "Request Desktop Site" does the same on iPhone — Firefox and Chrome for iOS
 * included, since the setting rewrites the UA without changing the engine. What
 * those cases keep is a touch-capable `navigator` and, usually, an iOS
 * `platform`, so all three signals are consulted. `platform` is deprecated but
 * still the most direct tell, and a real Mac reports maxTouchPoints 0.
 */
export interface IosProbe {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
}

export function isIosDevice(probe: IosProbe): boolean {
  const { userAgent, platform = "", maxTouchPoints = 0 } = probe;
  if (/iPad|iPhone|iPod/.test(userAgent)) return true;
  // A Mac-flavoured UA with an iOS platform is desktop-site mode.
  if (/iPad|iPhone|iPod/.test(platform)) return true;
  // iPadOS 13+ reports MacIntel for both; touch support is what separates it
  // from an actual Mac.
  return (platform === "MacIntel" || /Macintosh/.test(userAgent)) && maxTouchPoints > 1;
}
