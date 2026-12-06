/**
 * The minutes letterhead's own image, layout and text size — tenant settings
 * chosen on Settings › Minutes Tools. Client-safe: the settings card and the loader both
 * read it.
 *
 * Separate from `brandLogo` on purpose. The sidebar logo is a small round
 * icon; a minutes header is usually a wide banner. When no header image is
 * set the minutes fall back to the district logo, so a district that never
 * opens this card prints exactly what it printed before.
 *
 * The image is stored inline as a base64 data URL (like `brandLogo`), which is
 * why it is capped: the settings table is read whole by several pages, and the
 * cap is what keeps that cheap. The card downsizes to fit; the server refuses
 * anything over it.
 */
import { isMinutesSize, type MinutesSize } from "./text-sizes";

export const MINUTES_HEADER_IMAGE_SETTING_KEY = "minutesHeaderImage";
export const MINUTES_HEADER_LAYOUT_SETTING_KEY = "minutesHeaderLayout";
/** The letterhead title and district lines' size, one of MINUTES_SIZES. */
export const MINUTES_HEADER_SIZE_SETTING_KEY = "minutesHeaderSize";

/** Unset → 15pt: larger than the 11pt body without crowding the page. */
export const DEFAULT_MINUTES_HEADER_SIZE: MinutesSize = 15;

/** The stored size (a string, as settings are), or the default. */
export function resolveMinutesHeaderSize(stored: unknown): MinutesSize {
  const n = typeof stored === "string" && stored !== "" ? Number(stored) : NaN;
  return isMinutesSize(n) ? n : DEFAULT_MINUTES_HEADER_SIZE;
}

/**
 *   "left"        the image beside the title and district (the original)
 *   "center"      the image centered above centered title and district lines
 *   "image-only"  the image full width, with no title or district text — for a
 *                 banner that already carries the district's name
 *
 * The date, time and location lines print under all three.
 */
export const MINUTES_HEADER_LAYOUTS = ["left", "center", "image-only"] as const;
export type MinutesHeaderLayout = (typeof MINUTES_HEADER_LAYOUTS)[number];

export function isMinutesHeaderLayout(value: unknown): value is MinutesHeaderLayout {
  return typeof value === "string" && (MINUTES_HEADER_LAYOUTS as readonly string[]).includes(value);
}

/** What the finalized editor needs to draw the header: the image (null → the sidebar logo), the layout and the size. */
export interface MinutesHeaderDisplay {
  image: string | null;
  layout: MinutesHeaderLayout;
  size: MinutesSize;
}

/** Longest data URL the setting will hold (~260 KB of image). */
export const MINUTES_HEADER_IMAGE_MAX_CHARS = 350_000;
/** The card scales an upload down to fit this box before storing it. */
export const MINUTES_HEADER_IMAGE_MAX_WIDTH_PX = 1200;
export const MINUTES_HEADER_IMAGE_MAX_HEIGHT_PX = 360;

const DATA_URL_RE = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;

/** PNG or JPEG only — the two formats both the PDF and Word writers embed. */
export function isMinutesHeaderImage(value: string): boolean {
  return value.length <= MINUTES_HEADER_IMAGE_MAX_CHARS && DATA_URL_RE.test(value);
}

/** What the stored layout resolves to: unset picks the layout the image suits. */
export function resolveMinutesHeaderLayout(stored: unknown, hasImage: boolean): MinutesHeaderLayout {
  if (isMinutesHeaderLayout(stored)) return stored;
  return hasImage ? "center" : "left";
}

/** Pixel size of a PNG or JPEG, read from its header. Null if unrecognised. */
export function imageSize(bytes: Uint8Array): { width: number; height: number; type: "png" | "jpg" } | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20), type: "png" };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    // Walk the JPEG segments to the first start-of-frame marker.
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return null;
      const marker = bytes[i + 1];
      const length = (bytes[i + 2] << 8) | bytes[i + 3];
      const isSof =
        marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        return {
          height: (bytes[i + 5] << 8) | bytes[i + 6],
          width: (bytes[i + 7] << 8) | bytes[i + 8],
          type: "jpg",
        };
      }
      i += 2 + length;
    }
  }
  return null;
}

/**
 * The box, in points, a header image is scaled into (aspect ratio kept, never
 * enlarged past its own pixels at 96 dpi). Only the two banner layouts use it:
 * "left" keeps the original logo box, which scales small logos up. The PDF
 * uses points as is;
 * Word takes pixels, so it multiplies by 4/3.
 */
export function headerImageBoxPt(
  layout: Exclude<MinutesHeaderLayout, "left">,
  size: { width: number; height: number }
): { width: number; height: number } {
  const [maxW, maxH] = layout === "center" ? [360, 50] : [540, 110];
  const ownW = (size.width * 3) / 4;
  const ownH = (size.height * 3) / 4;
  const scale = Math.min(maxW / size.width, maxH / size.height, ownW / size.width, ownH / size.height);
  return {
    width: Math.max(1, Math.round(size.width * scale * 10) / 10),
    height: Math.max(1, Math.round(size.height * scale * 10) / 10),
  };
}
