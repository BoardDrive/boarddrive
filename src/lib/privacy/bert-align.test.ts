import { describe, it, expect } from "vitest";
import { alignPersonSpans, chunkForBert, chunkNeedingModel, sentenceNeedsModel, type BertToken } from "./bert-align";

/** Tokens as the pipeline emits them with ignore_labels: [], indexed from 1 like [CLS]-offset ids. */
const tokens = (pairs: Array<[string, string]>): BertToken[] =>
  pairs.map(([entity, word], i) => ({ entity, word, index: i + 1 }));

const found = (text: string, t: BertToken[]) => alignPersonSpans(text, t).map((s) => text.slice(s.start, s.end));

describe("alignPersonSpans", () => {
  it("maps wordpieces back to character spans, joining continuations", () => {
    const text = "Contact Okonkwo about Ximena Nwachukwu's placement.";
    const t = tokens([
      ["O", "Contact"], ["B-PER", "Ok"], ["O", "##on"], ["I-PER", "##kwo"], ["O", "about"],
      ["B-PER", "X"], ["I-PER", "##ime"], ["I-PER", "##na"], ["I-PER", "N"], ["I-PER", "##wa"],
      ["I-PER", "##chukwu"], ["O", "'"], ["O", "s"], ["O", "placement"], ["O", "."],
    ]);
    expect(found(text, t)).toEqual(["Okonkwo", "Ximena Nwachukwu"]);
  });

  it("widens a name labeled from a middle wordpiece to the whole word", () => {
    // The model labels "Etx" O and "##eberria" I-PER; "xeberria" matches no roster entry.
    const text = "Per Marisol Etxeberria, the bus route changes.";
    const t = tokens([
      ["O", "Per"], ["B-PER", "Marisol"], ["O", "Et"], ["O", "##x"], ["I-PER", "##eberria"], ["O", ","],
    ]);
    expect(found(text, t)).toEqual(["Marisol Etxeberria"]);
  });

  it("joins a title or initial split from the name by a period", () => {
    const text = "Ms. Flynn requested an evaluation.";
    const t = tokens([["B-PER", "Ms"], ["B-PER", "."], ["B-PER", "Flynn"], ["O", "requested"]]);
    expect(found(text, t)).toEqual(["Ms. Flynn"]);
  });

  it("keeps a possessive outside the span so the roster can match the surname", () => {
    const text = "Okonkwo's report";
    const t = tokens([["B-PER", "Okonkwo"], ["O", "'"], ["O", "s"], ["O", "report"]]);
    expect(found(text, t)).toEqual(["Okonkwo"]);
  });

  it("skips a piece it cannot find instead of losing its place", () => {
    const text = "Records for Aigerim Ngata.";
    const t = tokens([["O", "Records"], ["O", "for"], ["B-PER", "[UNK]"], ["B-PER", "Aigerim"], ["I-PER", "Ngata"]]);
    expect(found(text, t)).toEqual(["Aigerim Ngata"]);
  });
});

describe("chunkForBert", () => {
  const long = Array.from({ length: 40 }, (_, i) => `Sentence ${i} is about Ximena Okafor at some length.`).join(" ");

  it("covers the text exactly, in order, with offsets that index the original", () => {
    const parts = chunkForBert(long);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((p) => p.text).join("")).toBe(long);
    for (const p of parts) expect(long.slice(p.offset, p.offset + p.text.length)).toBe(p.text);
  });

  it("keeps every chunk under the size the model can take without truncating", () => {
    for (const p of chunkForBert(long)) expect(p.text.length).toBeLessThanOrEqual(1_000);
  });

  it("cuts at a sentence end rather than through a name", () => {
    for (const p of chunkForBert(long).slice(0, -1)) expect(p.text.trimEnd().endsWith(".")).toBe(true);
  });
});

describe("sentenceNeedsModel", () => {
  it.each([
    "The board approved the budget as presented.",
    "Funding for this purchase is included in the current year budget.",
    "This item is presented for discussion only.",
  ])("skips a sentence with nothing for a cased model to see: %s", (sentence) => {
    expect(sentenceNeedsModel(sentence)).toBe(false);
  });

  it.each([
    "Hope was absent three days this week.",
    "May was absent three days this week.",
    "Will was suspended for three days.",
    "Kowalczyk was absent 14 days in October.",
    "The parents of Thiago Quispe requested a hearing.",
    "RE: JAYDEN SMITH — RESIDENCY APPEAL",
  ])("keeps a sentence that may hold a name: %s", (sentence) => {
    expect(sentenceNeedsModel(sentence)).toBe(true);
  });
});

describe("chunkNeedingModel", () => {
  const prose = "The district received three bids for the project and recommends approval. ";
  const named = "Expulsion hearing for student Oluwaseun Adebayo, grade 10. ";

  it("sends short text whole, lowercase included, exactly as chunkForBert does", () => {
    const text = "re: yaretzi ibarra attendance";
    expect(chunkNeedingModel(text)).toEqual(chunkForBert(text));
  });

  it("sends a long document's name sentences and skips the boilerplate", () => {
    const text = prose.repeat(30) + named + prose.repeat(30);
    const parts = chunkNeedingModel(text);
    const sent = parts.map((p) => p.text).join("");
    expect(sent).toContain("Oluwaseun Adebayo");
    expect(sent.length).toBeLessThan(text.length / 10);
    for (const p of parts) expect(text.slice(p.offset, p.offset + p.text.length)).toBe(p.text);
  });
});
