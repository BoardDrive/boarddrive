import { describe, expect, it } from "vitest";
import { redactHead, REDACT_HEAD_MARGIN } from "./redact-head";

// Stand-in redactor: replaces whole SSNs only, so a split one is "undetected".
const redactSsn = async (t: string) => t.replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[SSN_1]");

describe("redactHead", () => {
  it("never lets an entity split by the cut through", async () => {
    const ssn = "123-45-6789";
    // Place the SSN so the raw window cut lands inside it.
    const cut = 100 + REDACT_HEAD_MARGIN;
    const text = "a".repeat(cut - 6) + " " + ssn + " tail".repeat(200);
    const out = await redactHead(text, 100, redactSsn);
    expect(out).toBe("a".repeat(100));
    expect(out).not.toMatch(/\d/);
  });

  it("redacts an entity that straddles maxChars rather than slicing it raw", async () => {
    const text = "a".repeat(94) + " 123-45-6789 " + "b".repeat(2000);
    const out = await redactHead(text, 100, redactSsn);
    // Redaction shrank the window by 4, so the result is 4 short of maxChars.
    expect(out).toBe("a".repeat(94) + " [");
    expect(out).not.toMatch(/\d/);
  });

  it("returns the whole redacted text when it fits in the window", async () => {
    const text = "SSN 123-45-6789 end";
    expect(await redactHead(text, 100, redactSsn)).toBe("SSN [SSN_1] end");
  });

  it("propagates a redaction failure", async () => {
    const boom = async () => {
      throw new Error("redaction failed");
    };
    await expect(redactHead("x".repeat(10), 5, boom)).rejects.toThrow("redaction failed");
  });
});
