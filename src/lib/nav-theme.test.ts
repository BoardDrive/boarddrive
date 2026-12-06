import { describe, expect, it } from "vitest";
import {
  NAV_DEFAULT_BG,
  SIDEBAR_THEMES,
  isLightColor,
  navPalette,
  resolveSidebarBg,
  sidebarThemeFor,
  sidebarTint,
} from "./nav-theme";

describe("SIDEBAR_THEMES", () => {
  it("starts with the default grey", () => {
    expect(SIDEBAR_THEMES[0].bg).toBe(NAV_DEFAULT_BG);
  });

  it("offers only light colours, so the sidebar keeps its dark-on-light text", () => {
    for (const t of SIDEBAR_THEMES) {
      expect(isLightColor(t.bg), t.id).toBe(true);
      expect(navPalette(t.bg).isDark, t.id).toBe(false);
    }
  });

  it("stores lowercase hex, which sidebarThemeFor matches against", () => {
    for (const t of SIDEBAR_THEMES) expect(t.bg).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("has unique ids and colours", () => {
    expect(new Set(SIDEBAR_THEMES.map((t) => t.id)).size).toBe(SIDEBAR_THEMES.length);
    expect(new Set(SIDEBAR_THEMES.map((t) => t.bg)).size).toBe(SIDEBAR_THEMES.length);
  });
});

describe("resolveSidebarBg", () => {
  const sage = SIDEBAR_THEMES.find((t) => t.id === "sage")!.bg;

  it("falls back to the default grey when nothing is stored", () => {
    expect(resolveSidebarBg(null, true)).toBe(NAV_DEFAULT_BG);
    expect(resolveSidebarBg(undefined, false)).toBe(NAV_DEFAULT_BG);
    expect(resolveSidebarBg("", false)).toBe(NAV_DEFAULT_BG);
  });

  it("honours a palette colour in both deployment modes, whatever its case", () => {
    expect(resolveSidebarBg(sage, true)).toBe(sage);
    expect(resolveSidebarBg(sage.toUpperCase(), true)).toBe(sage);
    expect(resolveSidebarBg(` ${sage} `, false)).toBe(sage);
  });

  it("ignores an off-palette colour in multi-tenant (the old navy default)", () => {
    expect(resolveSidebarBg("#1F3263", true)).toBe(NAV_DEFAULT_BG);
  });

  it("keeps a legacy custom colour in single-tenant", () => {
    expect(resolveSidebarBg("#1F3263", false)).toBe("#1F3263");
  });

  it("rejects anything that is not a six-digit hex, since it lands in a <style> tag", () => {
    expect(resolveSidebarBg("red; } body { display:none", false)).toBe(NAV_DEFAULT_BG);
    expect(resolveSidebarBg("</style><script>", false)).toBe(NAV_DEFAULT_BG);
    expect(resolveSidebarBg("#fff", false)).toBe(NAV_DEFAULT_BG);
  });
});

describe("sidebarThemeFor", () => {
  it("returns undefined off the palette", () => {
    expect(sidebarThemeFor("#1F3263")).toBeUndefined();
    expect(sidebarThemeFor(null)).toBeUndefined();
  });
});

describe("sidebarTint", () => {
  it("passes a light sidebar through and swaps a dark one for the default grey", () => {
    const sky = SIDEBAR_THEMES.find((t) => t.id === "sky")!.bg;
    expect(sidebarTint(sky)).toBe(sky);
    expect(sidebarTint("#1F3263")).toBe(NAV_DEFAULT_BG);
  });
});
