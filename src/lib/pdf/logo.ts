import { readFile } from "fs/promises";
import { join } from "path";
import { getTenantSetting, getPlatformSetting } from "@/lib/settings";
import {
  MINUTES_HEADER_IMAGE_SETTING_KEY,
  MINUTES_HEADER_LAYOUT_SETTING_KEY,
  MINUTES_HEADER_SIZE_SETTING_KEY,
  isMinutesHeaderImage,
  resolveMinutesHeaderLayout,
  resolveMinutesHeaderSize,
  type MinutesHeaderDisplay,
  type MinutesHeaderLayout,
} from "@/lib/minutes/header-image";
import type { MinutesSize } from "@/lib/minutes/text-sizes";

let cachedFallback: Uint8Array | undefined;
let fallbackAttempted = false;

async function loadFallbackLogo(): Promise<Uint8Array | undefined> {
  if (fallbackAttempted) return cachedFallback;
  fallbackAttempted = true;
  try {
    cachedFallback = new Uint8Array(await readFile(join(process.cwd(), "public", "logo.png")));
  } catch {
    // public/logo.png is optional — installs without one just render the header without a logo
  }
  return cachedFallback;
}

function dataUrlToBytes(dataUrl: string): Uint8Array | undefined {
  const match = dataUrl.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/);
  if (!match) return undefined;
  try {
    return new Uint8Array(Buffer.from(match[1], "base64"));
  } catch {
    return undefined;
  }
}

/**
 * Resolve the logo bytes to embed in a meeting's PDF header. Prefers the
 * tenant-scoped brandLogo setting (a PNG/JPG data URL from the admin UI)
 * and falls back to public/logo.png.
 */
export async function loadMeetingLogo(
  tenantId: string | null | undefined
): Promise<Uint8Array | undefined> {
  const branded = await (tenantId
    ? getTenantSetting("brandLogo", tenantId)
    : getPlatformSetting("brandLogo")
  ).catch(() => null);
  if (branded) {
    const bytes = dataUrlToBytes(branded);
    if (bytes && bytes.length > 0) return bytes;
  }
  return loadFallbackLogo();
}

interface MinutesHeader {
  /** The minutes' own header image, else the district logo. */
  logoBytes?: Uint8Array;
  layout: MinutesHeaderLayout;
  /** The title and district lines' size. */
  size: MinutesSize;
}

/** The three minutes-header settings, as stored. */
async function readMinutesHeaderSettings(tenantId: string | null | undefined) {
  if (!tenantId) return { image: null, layout: null, size: null };
  const [image, layout, size] = await Promise.all([
    getTenantSetting(MINUTES_HEADER_IMAGE_SETTING_KEY, tenantId).catch(() => null),
    getTenantSetting(MINUTES_HEADER_LAYOUT_SETTING_KEY, tenantId).catch(() => null),
    getTenantSetting(MINUTES_HEADER_SIZE_SETTING_KEY, tenantId).catch(() => null),
  ]);
  return { image, layout, size };
}

/**
 * The image, layout and size for a minutes letterhead. The district's minutes
 * header image wins when it is set and valid; otherwise this is
 * `loadMeetingLogo`, so a district that never set one prints its logo.
 */
export async function loadMinutesHeader(
  tenantId: string | null | undefined
): Promise<MinutesHeader> {
  const { image, layout, size } = await readMinutesHeaderSettings(tenantId);
  const own = image && isMinutesHeaderImage(image) ? dataUrlToBytes(image) : undefined;
  if (own && own.length > 0) {
    return { logoBytes: own, layout: resolveMinutesHeaderLayout(layout, true), size: resolveMinutesHeaderSize(size) };
  }
  const logoBytes = await loadMeetingLogo(tenantId);
  return { logoBytes, layout: resolveMinutesHeaderLayout(layout, false), size: resolveMinutesHeaderSize(size) };
}

/**
 * The minutes header as a browser draws it: the district's own header image as
 * a data URL (null when none is set, so the page falls back to the sidebar logo
 * exactly as the PDF falls back to `loadMeetingLogo`) and the resolved layout.
 * Same validity rule as `loadMinutesHeader`, so the editor and the exports agree.
 */
export async function loadMinutesHeaderDisplay(
  tenantId: string | null | undefined
): Promise<MinutesHeaderDisplay> {
  const { image, layout, size } = await readMinutesHeaderSettings(tenantId);
  const own = image && isMinutesHeaderImage(image) ? image : null;
  return { image: own, layout: resolveMinutesHeaderLayout(layout, !!own), size: resolveMinutesHeaderSize(size) };
}
