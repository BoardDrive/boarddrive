/**
 * The sidebar's colour system.
 *
 * Extracted from nav-bar.tsx so every caller derives its palette from the
 * same function rather than a copy. The point of the extraction is that
 * it looks like the real one; two hand-kept colour tables would diverge on the
 * first tweak to either.
 *
 * The palette is a pure function of one input — the sidebar background — so a
 * district's brand colour flips every foreground, divider, and hover shade
 * together. That is why `isDark` is computed rather than configured.
 */

/** Width of the primary sidebar, in px. */
export const NAV_PRIMARY_WIDTH = 232;

/**
 * The sidebar's own grey, before a district brands it.
 *
 * Shared so page chrome that sits against the sidebar can match it rather
 * than approximate it. Deliberately the DEFAULT rather than the live
 * `--brand-dark`: a district may brand its sidebar any colour, including a
 * dark one, and chrome that follows it there would have to re-derive its
 * foreground too. This is the grey the sidebar is for every district that has
 * not chosen otherwise, and for every multi-tenant deployment, which ignores
 * the brand colour outright.
 */
export const NAV_DEFAULT_BG = "#f1f4f6";

/**
 * The sidebar colours a district can pick from Settings → Branding: the
 * default grey plus five light tints of about the same lightness, so every
 * choice keeps the light sidebar's dark-on-light foreground. Stored as the
 * `brandDark` setting (the key predates the palette being light).
 */
export const SIDEBAR_THEMES = [
  { id: "gray", label: "Gray", bg: NAV_DEFAULT_BG },
  { id: "sky", label: "Sky", bg: "#e7f0fa" },
  { id: "sage", label: "Sage", bg: "#e6f2ea" },
  { id: "sand", label: "Sand", bg: "#f5efe3" },
  { id: "lavender", label: "Lavender", bg: "#eeebf8" },
  { id: "blush", label: "Blush", bg: "#f8eaed" },
] as const;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** The palette entry a stored value names, or undefined for anything else. */
export function sidebarThemeFor(value: string | null | undefined) {
  const v = value?.trim().toLowerCase();
  return SIDEBAR_THEMES.find((t) => t.bg === v);
}

/**
 * The sidebar background for a stored `brandDark` value.
 *
 * Multi-tenant honours only the palette above. Districts there were never
 * offered a free colour, yet the Settings page used to save a navy default
 * with every other field, so a stored value outside the palette is noise, not
 * a choice. Single-tenant keeps any well-formed hex (a legacy custom colour,
 * dark ones included — `navPalette` flips the foreground for those).
 * Malformed values fall back in both, since this string is written into a
 * `<style>` tag.
 */
export function resolveSidebarBg(
  brandDark: string | null | undefined,
  isMultiTenant: boolean,
): string {
  const theme = sidebarThemeFor(brandDark);
  if (theme) return theme.bg;
  if (isMultiTenant || !brandDark || !HEX_COLOR.test(brandDark.trim())) return NAV_DEFAULT_BG;
  return brandDark.trim();
}

/**
 * The tint for chrome that sits against the sidebar (the edge tabs): the
 * sidebar's own colour when it is light, else the default grey — a dark
 * brand colour would need its own foreground there too.
 */
export function sidebarTint(sidebarBg: string): string {
  return isLightColor(sidebarBg) ? sidebarBg : NAV_DEFAULT_BG;
}

/** Perceived-luminance test (ITU-R BT.601). Expects `#rrggbb`. */
export function isLightColor(hex: string): boolean {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.5;
}

export interface NavPalette {
  isDark: boolean;
  /** Resting foreground — labels, icons. */
  fg: string;
  /** Active/emphasised foreground — the selected item, the district name. */
  fgActive: string;
  activeBg: string;
  /** Only set on light backgrounds; a shadow on a dark panel reads as grime. */
  activeBoxShadow: string | undefined;
  dividerColor: string;
  hoverBg: string;
}

export function navPalette(sidebarBg: string): NavPalette {
  const isDark = !isLightColor(sidebarBg);
  return {
    isDark,
    fg: isDark ? "rgba(255,255,255,0.65)" : "var(--text-muted)",
    fgActive: isDark ? "#ffffff" : "var(--primary-900)",
    activeBg: isDark ? "rgba(255,255,255,0.13)" : "var(--surface-container-lowest, #fff)",
    activeBoxShadow: isDark ? undefined : "0 1px 4px rgba(0,32,69,0.07)",
    dividerColor: isDark ? "rgba(255,255,255,0.1)" : "var(--surface-container-highest, #e0e3e5)",
    hoverBg: isDark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.07)",
  };
}

/**
 * The CSS custom properties the sidebar publishes to its subtree. Descendants
 * (hover states, FontSizeControl) reference these rather than taking props.
 */
export function navPaletteVars(p: NavPalette): Record<string, string> {
  return {
    "--nav-fg": p.fg,
    "--nav-fg-active": p.fgActive,
    "--nav-active-bg": p.activeBg,
    "--nav-hover-bg": p.hoverBg,
    "--nav-divider": p.dividerColor,
  };
}
