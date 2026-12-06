import { describe, it, expect } from "vitest";
import { renamedTitle, sectionItemLabel } from "./agenda-titles";

describe("sectionItemLabel", () => {
  it("prepends the section number to the item letter", () => {
    expect(sectionItemLabel("1. Opening", "A. Roll Call")).toBe("1-A. Roll Call");
    expect(sectionItemLabel("12. Action Items", "AB. Transportation contract")).toBe(
      "12-AB. Transportation contract"
    );
  });

  it("leaves the title alone when either half has no prefix", () => {
    expect(sectionItemLabel("Opening", "A. Roll Call")).toBe("A. Roll Call");
    expect(sectionItemLabel("1. Opening", "Roll Call")).toBe("Roll Call");
  });
});

describe("renamedTitle", () => {
  it("is undefined when the autosave resends the stored title", () => {
    expect(renamedTitle("B. Budget review", "B. Budget review")).toBeUndefined();
  });

  it("ignores the prefix on either side", () => {
    expect(renamedTitle("Budget review", "B. Budget review")).toBeUndefined();
    expect(renamedTitle("A. Budget review", "B. Budget review")).toBeUndefined();
    expect(renamedTitle("3. Action Items", "2. Action Items")).toBeUndefined();
  });

  it("returns the bare name on a real rename", () => {
    expect(renamedTitle("B. Budget amendment", "B. Budget review")).toBe("Budget amendment");
    expect(renamedTitle("Budget amendment", "B. Budget review")).toBe("Budget amendment");
  });

  it("is undefined when no title was sent", () => {
    expect(renamedTitle(undefined, "B. Budget review")).toBeUndefined();
    expect(renamedTitle(null, "B. Budget review")).toBeUndefined();
  });
});
