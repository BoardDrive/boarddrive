import { beforeEach, describe, expect, it, vi } from "vitest";

const redact = vi.fn();
vi.mock("@/lib/board-context", async (orig) => ({
  ...(await orig<typeof import("@/lib/board-context")>()),
  redactBoardTexts: (...a: unknown[]) => redact(...a),
}));

import { matchesAfterRedaction, redactsForStatus, textsForRelease } from "./tools";

const TENANT = "0f8b5f8e-1c2d-4e3f-9a0b-123456789abc";

beforeEach(() => {
  redact.mockReset().mockImplementation(async (parts: string[]) => parts.map(() => "[PERSON_1]"));
});

describe("redactsForStatus", () => {
  it("sends only published meetings verbatim", () => {
    expect(redactsForStatus("PUBLISHED")).toBe(false);
    for (const s of ["DRAFT", "REVIEW", "ARCHIVED", ""]) expect(redactsForStatus(s)).toBe(true);
  });
});

describe("textsForRelease", () => {
  it("leaves published text exactly as stored and never calls the redactor", async () => {
    const out = await textsForRelease(
      [
        { text: "Adjourn the Board of Education Committee of the Whole Meeting", status: "PUBLISHED" },
        { text: "E. Plan on a Page: Instructional rounds", status: "PUBLISHED" },
      ],
      TENANT
    );
    expect(out).toEqual({
      texts: [
        "Adjourn the Board of Education Committee of the Whole Meeting",
        "E. Plan on a Page: Instructional rounds",
      ],
      redacted: false,
    });
    expect(redact).not.toHaveBeenCalled();
  });

  it("redacts draft and review text in one batch and keeps the order", async () => {
    const out = await textsForRelease(
      [
        { text: "published one", status: "PUBLISHED" },
        { text: "draft one", status: "DRAFT" },
        { text: "published two", status: "PUBLISHED" },
        { text: "review one", status: "REVIEW" },
      ],
      TENANT
    );
    expect(redact).toHaveBeenCalledOnce();
    expect(redact).toHaveBeenCalledWith(["draft one", "review one"], TENANT);
    expect(out).toEqual({
      texts: ["published one", "[PERSON_1]", "published two", "[PERSON_1]"],
      redacted: true,
    });
  });

  it("still fails closed: a redactor error is not swallowed", async () => {
    redact.mockRejectedValue(new Error("redaction unavailable"));
    await expect(textsForRelease([{ text: "draft", status: "DRAFT" }], TENANT)).rejects.toThrow(
      "redaction unavailable"
    );
  });
});

describe("search after release", () => {
  it("keeps every published hit and drops a draft hit whose match was redacted", async () => {
    const { texts } = await textsForRelease(
      [
        { text: "Smith Field turf", status: "PUBLISHED" },
        { text: "Expulsion of Smith", status: "DRAFT" },
      ],
      TENANT
    );
    const results = texts.map((title) => ({ title }));
    expect(matchesAfterRedaction(results, "smith")).toEqual([{ title: "Smith Field turf" }]);
  });
});
