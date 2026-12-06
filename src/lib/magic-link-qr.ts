/**
 * Encode a one-time sign-in URL as a QR image in the browser.
 *
 * The URL is a live session for whoever scans it, so it must never be sent to
 * a third-party QR API (those services see the token). `qrcode` draws locally
 * and returns an SVG data URL — no canvas, no network.
 */
export async function magicLinkQrDataUrl(url: string): Promise<string> {
  const QRCode = (await import("qrcode")).default;
  const svg = await QRCode.toString(url, {
    type: "svg",
    width: 320,
    margin: 2,
    errorCorrectionLevel: "M",
    color: { dark: "#1a365d", light: "#ffffff" },
  });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
