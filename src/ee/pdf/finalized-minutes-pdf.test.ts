import { describe, expect, it } from "vitest";
import { buildFinalizedMinutesPdf } from "./finalized-minutes-pdf";

describe("buildFinalizedMinutesPdf", () => {
  it("renders headings, lists, a table and marks without throwing", async () => {
    const pdf = await buildFinalizedMinutesPdf({
      letterhead: {
        title: "Regular Board Meeting Minutes",
        districtName: "Example CUSD 1",
        dateLine: "Monday, September 14, 2026",
        timeLine: "6:00 PM",
        locationLine: "Board Room",
      },
      html:
        '<h2>1. Opening</h2><p style="text-align: center"><strong>A.</strong> <em>x</em> <u>y</u></p>' +
        "<ol><li><p>one</p></li><li><p>two</p></li></ol><p></p>" +
        "<table><tbody><tr><th><p>H</p></th></tr><tr><td><p>C</p></td></tr></tbody></table>",
    });
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect(pdf.length).toBeGreaterThan(2000);
  }, 30_000);

  it.each(["left", "center", "image-only"] as const)("renders a banner header image in the %s layout", async (headerLayout) => {
    const pdf = await buildFinalizedMinutesPdf({
      letterhead: {
        title: "Regular Board Meeting Minutes",
        districtName: "Example CUSD 1",
        dateLine: "Monday, September 14, 2026",
        timeLine: "",
        locationLine: "",
      },
      html: "<p>Body</p>",
      logoBytes: new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAZAAAABkCAIAAAAnqfEgAAABEklEQVR42u3UQQ0AAAjEsHOCD6ShHh2QJlWwx1I9ACdEAsCwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCDEsFwLAADAswLADDAjAswLAADAvAsADDAjAsAMMCDAvAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIMSwXAsAAMCzAsAMMCMCzAsAAMC8CwAMMCMCwAwwIMC8CwAAwLMCwAwwIwLMCwAAwLwLAAwwIwLADDAgwLwLAADAswLADDAgwLwLAADAswLADDAjAswLAADAvAsADDAjAsAMMC/lq6ntBB8uWuyQAAAABJRU5ErkJggg==", "base64")),
      headerLayout,
    });
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
  }, 30_000);
});
