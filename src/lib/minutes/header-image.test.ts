import { describe, expect, it } from "vitest";
import {
  MINUTES_HEADER_IMAGE_MAX_CHARS,
  headerImageBoxPt,
  imageSize,
  isMinutesHeaderImage,
  resolveMinutesHeaderLayout,
} from "./header-image";
import { validateTenantSettingValue, TENANT_WRITABLE_SETTING_KEYS } from "@/lib/settings";

/** A real 400x100 PNG, solid blue. */
export const BANNER_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAZAAAABkCAIAAAAnqfEgAAABEklEQVR42u3UQQ0AAAjEsHOCD6ShHh2QJlWwx1I9ACdEAsCwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCDEsFwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIMSwXAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMC/lq6ntBB8uWuyQAAAABJRU5ErkJggg==";

describe("minutes header image", () => {
  it("accepts a PNG or JPEG data URL and nothing else", () => {
    expect(isMinutesHeaderImage(`data:image/png;base64,${BANNER_PNG_BASE64}`)).toBe(true);
    expect(isMinutesHeaderImage("data:image/jpeg;base64,/9j/4AAQ")).toBe(true);
    expect(isMinutesHeaderImage("data:image/svg+xml;base64,PHN2Zz4=")).toBe(false);
    expect(isMinutesHeaderImage("data:image/gif;base64,R0lGOD")).toBe(false);
    expect(isMinutesHeaderImage("https://example.com/banner.png")).toBe(false);
    expect(isMinutesHeaderImage("data:image/png;base64,<script>")).toBe(false);
  });

  it("refuses an image over the cap", () => {
    const big = "data:image/png;base64," + "A".repeat(MINUTES_HEADER_IMAGE_MAX_CHARS);
    expect(isMinutesHeaderImage(big)).toBe(false);
  });

  it("reads the pixel size from the header", () => {
    const bytes = new Uint8Array(Buffer.from(BANNER_PNG_BASE64, "base64"));
    expect(imageSize(bytes)).toEqual({ width: 400, height: 100, type: "png" });
  });

  it("defaults the layout to the one the image suits", () => {
    expect(resolveMinutesHeaderLayout(undefined, false)).toBe("left");
    expect(resolveMinutesHeaderLayout("", true)).toBe("center");
    expect(resolveMinutesHeaderLayout("image-only", false)).toBe("image-only");
    expect(resolveMinutesHeaderLayout("nonsense", true)).toBe("center");
  });

  it("scales a banner into its box, keeping the aspect ratio and never enlarging", () => {
    const big = headerImageBoxPt("center", { width: 2000, height: 500 });
    expect(big.width).toBeLessThanOrEqual(360);
    expect(big.height).toBeLessThanOrEqual(50);
    expect(big.width / big.height).toBeCloseTo(4, 1);
    const small = headerImageBoxPt("image-only", { width: 40, height: 10 });
    expect(small.width).toBeCloseTo(30, 0);
  });

  it("is writable and validated through the settings endpoint", () => {
    expect(TENANT_WRITABLE_SETTING_KEYS.has("minutesHeaderImage")).toBe(true);
    expect(TENANT_WRITABLE_SETTING_KEYS.has("minutesHeaderLayout")).toBe(true);
    expect(validateTenantSettingValue("minutesHeaderImage", "")).toBeNull();
    expect(validateTenantSettingValue("minutesHeaderImage", "javascript:alert(1)")).not.toBeNull();
    expect(validateTenantSettingValue("minutesHeaderLayout", "center")).toBeNull();
    expect(validateTenantSettingValue("minutesHeaderLayout", "diagonal")).not.toBeNull();
  });
});
