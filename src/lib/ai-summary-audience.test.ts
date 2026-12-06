import { describe, expect, it } from "vitest";
import { summaryInputsFor } from "./ai-summary-audience";

const item = {
  aiSummary: "Board-only: this concerns a named student.",
  attachments: [
    { id: "pub", isPrivate: false },
    { id: "priv", isPrivate: true },
  ],
};

describe("summaryInputsFor", () => {
  it("never gives the public description the Private note or a private attachment", () => {
    const out = summaryInputsFor("description", item);
    expect(out.privateNote).toBeNull();
    expect(out.attachments.map((a) => a.id)).toEqual(["pub"]);
  });

  it("gives the board summary the Private note and every attachment the board can open", () => {
    const out = summaryInputsFor("itemSummary", item);
    expect(out.privateNote).toBe(item.aiSummary);
    expect(out.attachments.map((a) => a.id)).toEqual(["pub", "priv"]);
  });

  it("does not feed the Private note back into itself", () => {
    expect(summaryInputsFor("aiSummary", item).privateNote).toBeNull();
  });
});
