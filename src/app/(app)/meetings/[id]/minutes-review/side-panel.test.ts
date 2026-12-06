import { describe, expect, it } from "vitest";
import { sidePanelWidth } from "./side-panel";

describe("sidePanelWidth", () => {
  it("keeps the player in the shelf when the column's text would drop below 860px", () => {
    // 1920 window, sidebar open, shelf open: ~1160px for the column.
    expect(sidePanelWidth(1160)).toBeNull();
    // Just short: 860 + 48 padding + 340 panel + 32 gaps = 1280.
    expect(sidePanelWidth(1279)).toBeNull();
  });

  it("takes the minimum panel once the column can keep 860px of text", () => {
    expect(sidePanelWidth(1280)).toBe(340);
    // 1920 window, sidebar collapsed, shelf open: ~1330px.
    expect(sidePanelWidth(1330)).toBe(340);
  });

  it("grows into what the full-width column does not need, up to 440px", () => {
    // Full 1024 column + 32 gaps = 1056, so 1456 leaves 400.
    expect(sidePanelWidth(1456)).toBe(400);
    expect(sidePanelWidth(2400)).toBe(440);
  });
});
