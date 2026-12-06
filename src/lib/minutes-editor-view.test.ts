import { describe, it, expect } from "vitest";
import {
  isMinutesEditorView,
  resolveMinutesEditorView,
} from "./minutes-editor-view";

describe("isMinutesEditorView", () => {
  it("accepts the two drawings and nothing else", () => {
    expect(isMinutesEditorView("forms")).toBe(true);
    expect(isMinutesEditorView("cards")).toBe(true);
    expect(isMinutesEditorView("paper")).toBe(false);
    expect(isMinutesEditorView("Cards")).toBe(false);
    expect(isMinutesEditorView("")).toBe(false);
    expect(isMinutesEditorView(null)).toBe(false);
    expect(isMinutesEditorView(undefined)).toBe(false);
  });
});

describe("resolveMinutesEditorView", () => {
  it("defaults to the list editor when nothing has been chosen", () => {
    expect(resolveMinutesEditorView({})).toBe("forms");
  });

  it("keeps the remembered choice", () => {
    expect(resolveMinutesEditorView({ stored: "forms" })).toBe("forms");
    expect(resolveMinutesEditorView({ stored: "cards" })).toBe("cards");
  });

  it("takes an explicit link over the remembered choice", () => {
    expect(resolveMinutesEditorView({ override: "forms", stored: "cards" })).toBe("forms");
    expect(resolveMinutesEditorView({ override: "cards", stored: "forms" })).toBe("cards");
  });

  it("falls a retired Paper choice back to the next answer", () => {
    expect(resolveMinutesEditorView({ override: "paper", stored: "paper" })).toBe("forms");
    expect(resolveMinutesEditorView({ override: "paper", stored: "cards" })).toBe("cards");
  });

  it("ignores junk in either place rather than failing", () => {
    expect(resolveMinutesEditorView({ override: "sheet", stored: "cards" })).toBe("cards");
    expect(resolveMinutesEditorView({ override: null, stored: "classic" })).toBe("forms");
  });
});
