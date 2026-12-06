import { describe, expect, it } from "vitest";
import { exportedStamp, minutesExportFileName } from "./export-filename";

describe("minutesExportFileName", () => {
  it("stamps the export in the district's time zone", () => {
    // 15:52 UTC on 2026-10-14 is 10:52 AM in Chicago (CDT).
    const now = new Date("2026-10-14T15:52:00Z");
    expect(exportedStamp(now, "America/Chicago")).toBe("2026-10-14 at 1052am");
    expect(minutesExportFileName("2026-09-14", "pdf", now, "America/Chicago")).toBe(
      "2026-09-14-Minutes (exported 2026-10-14 at 1052am).pdf",
    );
  });

  it("uses the local date, not the UTC one, and 12-hour pm times", () => {
    // 02:05 UTC on the 15th is 9:05 PM on the 14th in Chicago.
    const now = new Date("2026-10-15T02:05:00Z");
    expect(exportedStamp(now, "America/Chicago")).toBe("2026-10-14 at 905pm");
  });

  it("has no characters Windows refuses in a filename", () => {
    const name = minutesExportFileName("2026-09-14", "docx", new Date(), "America/Chicago");
    expect(name).not.toMatch(/[\\/:*?"<>|]/);
  });
});
