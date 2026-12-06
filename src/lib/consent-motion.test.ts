import { describe, expect, it } from "vitest";
import { consentMotionToHtml } from "./consent-motion";

describe("consentMotionToHtml", () => {
  it("makes the lead-in a paragraph and each dash line a bullet", () => {
    const out = consentMotionToHtml(
      "I move to approve the following consent agenda items as presented:\n" +
        "- 7.A Regular Board Meeting Minutes of May 13, 2025;\n" +
        "- 7.C Accounts Payable in the amount of $1,234,567.89."
    );
    expect(out).toBe(
      "<p>I move to approve the following consent agenda items as presented:</p>" +
        "<ul><li><p>7.A Regular Board Meeting Minutes of May 13, 2025;</p></li>" +
        "<li><p>7.C Accounts Payable in the amount of $1,234,567.89.</p></li></ul>"
    );
  });

  it("builds the same list when the model returns HTML instead", () => {
    const out = consentMotionToHtml(
      "<p>I move to approve:</p><ul><li><p>7.A Minutes</p></li><li>7.B <strong>Bills</strong> &amp; claims</li></ul>"
    );
    expect(out).toBe("<p>I move to approve:</p><ul><li><p>7.A Minutes</p></li><li><p>7.B Bills &amp; claims</p></li></ul>");
  });

  it("keeps agenda prefixes but drops numbering and bullet glyphs", () => {
    const out = consentMotionToHtml("Lead:\n1. 7.A One\n• 7.B Two\n7.C Three");
    expect(out).toContain("<li><p>7.A One</p></li><li><p>7.B Two</p></li><li><p>7.C Three</p></li>");
  });

  it("escapes stray angle brackets rather than emitting them as markup", () => {
    expect(consentMotionToHtml("Lead:\n- Spend < $5,000")).toContain("Spend &lt; $5,000");
  });

  it("returns a lone paragraph when there are no items", () => {
    expect(consentMotionToHtml("I move to approve the consent agenda.")).toBe(
      "<p>I move to approve the consent agenda.</p>"
    );
  });
});
