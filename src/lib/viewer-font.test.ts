import { describe, expect, it } from "vitest";

import { validateTenantSettingValue } from "@/lib/settings";
import {
  DEFAULT_VIEWER_FONT,
  VIEWER_FONTS,
  VIEWER_FONT_SETTING_KEY,
  resolveViewerFont,
  viewerFontScale,
  usesNotesLayout,
  viewerFontStack,
} from "@/lib/viewer-font";

describe("viewer font", () => {
  it("offers three serif and three sans options", () => {
    expect(VIEWER_FONTS.filter((f) => f.kind === "serif")).toHaveLength(3);
    expect(VIEWER_FONTS.filter((f) => f.kind === "sans")).toHaveLength(3);
  });

  it("offers one style, Notes, which alone switches the layout", () => {
    expect(VIEWER_FONTS.filter((f) => f.kind === "style").map((f) => f.id)).toEqual(["notes"]);
    expect(usesNotesLayout("notes")).toBe(true);
    for (const f of VIEWER_FONTS) if (f.id !== "notes") expect(usesNotesLayout(f.id)).toBe(false);
    expect(resolveViewerFont("notes")).toBe("notes");
  });

  it("falls back to the default for unset or unknown values", () => {
    expect(resolveViewerFont(undefined)).toBe(DEFAULT_VIEWER_FONT);
    expect(resolveViewerFont("")).toBe(DEFAULT_VIEWER_FONT);
    expect(resolveViewerFont("comic-sans")).toBe(DEFAULT_VIEWER_FONT);
    expect(resolveViewerFont("manrope")).toBe("manrope");
  });

  it("has a stack for every option", () => {
    for (const f of VIEWER_FONTS) expect(viewerFontStack(f.id)).toBe(f.stack);
  });

  it("defaults to Inter, the app's body face", () => {
    expect(DEFAULT_VIEWER_FONT).toBe("inter");
  });

  it("scales each face to Inter's reading size, never shrinking one", () => {
    expect(viewerFontScale("inter")).toBe(1);
    for (const f of VIEWER_FONTS) {
      expect(f.scale).toBeGreaterThanOrEqual(1);
      expect(f.scale).toBeLessThan(1.2);
    }
    // The short-lowercase serif gets the largest correction.
    expect(viewerFontScale("newsreader")).toBe(Math.max(...VIEWER_FONTS.map((f) => f.scale)));
  });

  it("validates writes against the option list", () => {
    expect(validateTenantSettingValue(VIEWER_FONT_SETTING_KEY, "georgia")).toBeNull();
    expect(validateTenantSettingValue(VIEWER_FONT_SETTING_KEY, "")).toBeNull();
    expect(validateTenantSettingValue(VIEWER_FONT_SETTING_KEY, "nope")).toMatch(/must be one of/);
  });
});
