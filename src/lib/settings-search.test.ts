import { describe, expect, it } from "vitest";
import { SETTINGS_SEARCH_INDEX, searchSettings } from "@/lib/settings-search";
import { SETTINGS_PANEL_PATHS, type SettingsPanelId } from "@/lib/settings-modal-context";

describe("settings search index", () => {
  it("has unique ids", () => {
    const ids = SETTINGS_SEARCH_INDEX.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("only points at panels that exist", () => {
    for (const entry of SETTINGS_SEARCH_INDEX) {
      expect(SETTINGS_PANEL_PATHS[entry.panel]).toBeTruthy();
    }
  });

  it("covers every panel, so no page is unreachable by search", () => {
    const covered = new Set(SETTINGS_SEARCH_INDEX.map((e) => e.panel));
    for (const panel of Object.keys(SETTINGS_PANEL_PATHS) as SettingsPanelId[]) {
      expect(covered.has(panel)).toBe(true);
    }
  });
});

describe("searchSettings", () => {
  it("returns nothing for an empty query", () => {
    expect(searchSettings("")).toEqual([]);
    expect(searchSettings("   ")).toEqual([]);
  });

  it("ranks a label match above a keyword match", () => {
    const [first] = searchSettings("podcast");
    expect(first.id).toBe("aiPodcastEnabled");
  });

  it("finds a setting by a word that is not in its label", () => {
    const ids = searchSettings("logo").map((r) => r.id);
    expect(ids).toContain("branding-logo");
  });

  it("narrows on multiple tokens rather than widening", () => {
    const results = searchSettings("motion tracking");
    expect(results.map((r) => r.id)).toContain("showMotionTracking");
    expect(results.length).toBeLessThan(searchSettings("motion").length + 1);
  });

  it("drops results whose panel the session cannot open", () => {
    const visiblePanels = new Set<SettingsPanelId>(["meeting", "meeting-tools"]);
    const results = searchSettings("podcast", { visiblePanels });
    expect(results).toEqual([]);
  });

  it("is punctuation- and case-insensitive", () => {
    const ids = searchSettings("MAGIC LINK").map((r) => r.id);
    expect(ids).toContain("magicLinkInvitesEnabled");
  });
});
