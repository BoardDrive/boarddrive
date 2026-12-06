import { beforeEach, describe, expect, it, vi } from "vitest";

const redactPii = vi.fn(async (text: string) => text);
vi.mock("@/lib/privacy/redact", () => ({ redactPii: (t: string) => redactPii(t) }));

import { attachmentLine, htmlToPlainText, redactBoardItem, redactBoardTexts } from "./board-context";

const base = {
  title: "5-B. Budget amendment",
  description: "<p>Amend the <b>FY27</b> budget.</p><p>Second paragraph.</p>",
  recommendedAction: "<p>Approve the amendment.</p>",
  privateNote: "<p>Superintendent wants this passed before the audit.</p>",
  boardSummary: "<p>Adds $40k to transportation.</p>",
  attachments: [
    {
      fileName: "budget.pdf",
      description: "Line-item budget",
      aiSummary: "Transportation up $40k.",
      aiConsent: true,
    },
  ],
};

beforeEach(() => {
  redactPii.mockClear();
  redactPii.mockImplementation(async (text: string) => text);
});

describe("redactBoardItem", () => {
  it("reduces rich text to plain text and keeps every field", async () => {
    const ctx = await redactBoardItem(base);
    expect(ctx.title).toBe("5-B. Budget amendment");
    expect(ctx.description).toBe("Amend the FY27 budget.\nSecond paragraph.");
    expect(ctx.recommendedAction).toBe("Approve the amendment.");
    expect(ctx.privateNote).toBe("Superintendent wants this passed before the audit.");
    expect(ctx.boardSummary).toBe("Adds $40k to transportation.");
    expect(ctx.attachments).toEqual([
      { fileName: "budget.pdf", description: "Line-item budget", summary: "Transportation up $40k." },
    ]);
  });

  it("redacts every field, in one call", async () => {
    redactPii.mockImplementation(async (text: string) => text.replace(/Superintendent/g, "[PERSON]"));
    const ctx = await redactBoardItem(base);
    expect(redactPii).toHaveBeenCalledTimes(1);
    expect(ctx.privateNote).toBe("[PERSON] wants this passed before the audit.");
  });

  it("falls back to one call per field when the separator does not survive", async () => {
    let first = true;
    redactPii.mockImplementation(async (text: string) => {
      if (first) {
        first = false;
        return text.replace(/␞/g, "");
      }
      return text;
    });
    const ctx = await redactBoardItem(base);
    expect(redactPii.mock.calls.length).toBeGreaterThan(1);
    expect(ctx.recommendedAction).toBe("Approve the amendment.");
    expect(ctx.attachments[0].fileName).toBe("budget.pdf");
  });

  it("includes an attachment's summary only with consent, and never filters on private", async () => {
    const ctx = await redactBoardItem({
      ...base,
      attachments: [
        { fileName: "declined.pdf", description: "Cover memo", aiSummary: "should not appear", aiConsent: false },
        // A private attachment: the input type has no isPrivate to filter on,
        // and one that is consented is included like any other.
        { fileName: "private.pdf", description: null, aiSummary: "Board-only figures.", aiConsent: true },
      ],
    });
    expect(ctx.attachments[0].summary).toBe("");
    expect(JSON.stringify(ctx)).not.toContain("should not appear");
    expect(ctx.attachments[1].summary).toBe("Board-only figures.");
  });

  it("omits the Private note and board summary when the caller does not pass them", async () => {
    const ctx = await redactBoardItem({ ...base, privateNote: undefined, boardSummary: undefined });
    expect(ctx.privateNote).toBe("");
    expect(ctx.boardSummary).toBe("");
  });

  it("does not catch a redaction failure", async () => {
    redactPii.mockRejectedValue(new Error("redaction failed"));
    await expect(redactBoardItem(base)).rejects.toThrow("redaction failed");
  });
});

describe("helpers", () => {
  it("attachmentLine says so when there is nothing to describe", () => {
    expect(attachmentLine({ fileName: "a.pdf", description: "", summary: "" })).toBe(
      "a.pdf (no description available)"
    );
    expect(attachmentLine({ fileName: "a.pdf", description: "Memo", summary: "Two pages." })).toBe(
      "a.pdf: Memo — Two pages."
    );
  });

  it("htmlToPlainText decodes entities and collapses blank runs", () => {
    expect(htmlToPlainText("<p>A &amp; B</p><p></p><p></p><p>C</p>")).toBe("A & B\n\nC");
    expect(htmlToPlainText(null)).toBe("");
  });
});

describe("redactBoardTexts", () => {
  it("redacts the titles that frame items in one call and keeps their order", async () => {
    redactPii.mockImplementation(async (text: string) => text.replace(/Jane Smith/g, "[PERSON]"));
    const out = await redactBoardTexts(["Regular Meeting", "3. Hearing: Jane Smith", ""]);
    expect(redactPii).toHaveBeenCalledTimes(1);
    expect(out).toEqual(["Regular Meeting", "3. Hearing: [PERSON]", ""]);
  });

  it("skips the redactor when there is nothing to redact", async () => {
    expect(await redactBoardTexts(["", ""])).toEqual(["", ""]);
    expect(redactPii).not.toHaveBeenCalled();
  });
});
