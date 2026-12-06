import { createHash } from "node:crypto";

/**
 * The district logo is stored as a data URL (the settings page draws it to a
 * canvas and saves `toDataURL`). Handing that string to the client put the
 * whole image into every HTML document — once in the RSC payload, again in
 * each `<img src>` — where no browser cache could keep it. AppShell instead
 * hands out a URL to /api/config/brand-logo, versioned by the image's own
 * hash so it can be cached forever and changes the moment the logo does.
 */

export function parseImageDataUrl(value: string): { mime: string; bytes: Buffer } | null {
  const m = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(value);
  if (!m) return null;
  return { mime: m[1].toLowerCase(), bytes: Buffer.from(m[2], "base64") };
}

export function brandLogoVersion(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/**
 * What the client gets for a stored logo: a cacheable URL for a data URL, the
 * value unchanged for anything else (an ordinary URL already caches).
 */
export function brandLogoSrc(value: string | null, tenantSlug: string | null): string | null {
  if (!value) return null;
  if (!parseImageDataUrl(value)) return value;
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  return `${prefix}/api/config/brand-logo?v=${brandLogoVersion(value)}`;
}

/** Whether `value` is a URL brandLogoSrc() produced, rather than an image. */
export function isBrandLogoUrl(value: string): boolean {
  return /^(\/[^/?#]+)?\/api\/config\/brand-logo\?v=[0-9a-f]{16}$/.test(value);
}
