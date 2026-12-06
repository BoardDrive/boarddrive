import { describe, expect, it } from "vitest";
import { formatGeneratedDate } from "./minutes-generated-date";

describe("formatGeneratedDate", () => {
  it("pads every part, so the line keeps one width", () => {
    expect(formatGeneratedDate(new Date(2026, 10, 7, 9, 5))).toBe("11/07/2026 at 09:05 AM");
    expect(formatGeneratedDate(new Date(2026, 0, 3, 12, 30))).toBe("01/03/2026 at 12:30 PM");
    expect(formatGeneratedDate(new Date(2026, 0, 3, 0, 0))).toBe("01/03/2026 at 12:00 AM");
    expect(formatGeneratedDate(new Date(2026, 0, 3, 23, 59))).toBe("01/03/2026 at 11:59 PM");
  });

  it("returns nothing for an unreadable date", () => {
    expect(formatGeneratedDate("not a date")).toBe("");
  });
});
