import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];

let pageSet = { at: 0, pages: [] as { num: number; text: string }[], totalPages: 0 };
let whole = false;
const pickPages = vi.fn();
vi.mock("./document-pages", () => ({
  MAX_PAGES: 100,
  loadRedactedPages: async () => pageSet,
  fitsWhole: () => whole,
  pickPages: (...a: unknown[]) => {
    calls.push("pick");
    return pickPages(...a);
  },
}));

const answerDocumentQuestion = vi.fn();
vi.mock("@/ee/ai", () => ({
  answerDocumentQuestion: (...a: unknown[]) => {
    calls.push("answer");
    return answerDocumentQuestion(...a);
  },
}));

const recordAiSend = vi.fn(async () => {
  calls.push("record");
  return "d1";
});
const stampAiSend = vi.fn(async () => {});
vi.mock("@/lib/ai-privacy", () => ({
  recordAiSend: (...a: unknown[]) => recordAiSend(...(a as [])),
  stampAiSend: (...a: unknown[]) => stampAiSend(...(a as [])),
}));

import { askDocument } from "./ask-document";

const base = {
  tenantId: "t1",
  attachmentId: "a1",
  fileName: "contract.pdf",
  meetingId: "m1",
  agendaItemId: "i1",
  actorUserId: "u1",
  boardOnly: false,
};

const page = (num: number) => ({ num, text: `page ${num}` });

describe("askDocument", () => {
  beforeEach(() => {
    calls.length = 0;
    pickPages.mockReset();
    answerDocumentQuestion.mockReset();
    recordAiSend.mockClear();
    stampAiSend.mockClear();
    pageSet = { at: 0, pages: [page(1), page(9), page(14)], totalPages: 24 };
    whole = false;
  });

  it("says a scan has no text, and records and sends nothing", async () => {
    pageSet = { at: 0, pages: [], totalPages: 3 };
    const out = await askDocument({ ...base, question: "q", history: [] });
    expect(out).toEqual({ ok: false, reason: "no-text" });
    expect(recordAiSend).not.toHaveBeenCalled();
  });

  it("records the disclosure before the first send", async () => {
    pickPages.mockResolvedValue({ pages: [page(9)], byKeywords: false });
    answerDocumentQuestion.mockResolvedValue({ answer: "Yes.", pages: [9] });
    await askDocument({ ...base, question: "fuel?", history: [] });
    expect(calls).toEqual(["record", "pick", "answer"]);
    expect(stampAiSend).toHaveBeenCalledOnce();
  });

  it("names a board-only file in the record", async () => {
    pickPages.mockResolvedValue({ pages: [page(9)], byKeywords: false });
    answerDocumentQuestion.mockResolvedValue({ answer: "Yes.", pages: [9] });
    await askDocument({ ...base, boardOnly: true, question: "q", history: [] });
    expect(recordAiSend.mock.calls[0]).toEqual([expect.objectContaining({ detail: expect.stringContaining("board-only") })]);
  });

  it("searches a follow-up on its own words first, so a new subject is not searched as the old one", async () => {
    pickPages.mockResolvedValue({ pages: [page(14)], byKeywords: false });
    answerDocumentQuestion.mockResolvedValue({ answer: "By February 1.", pages: [14] });
    await askDocument({
      ...base,
      question: "How can the district end the contract early?",
      history: [
        { role: "user", content: "Is there a fuel surcharge?" },
        { role: "assistant", content: "Yes." },
      ],
    });
    expect(pickPages).toHaveBeenCalledOnce();
    expect(pickPages.mock.calls[0][0].question).toBe("How can the district end the contract early?");
    expect(answerDocumentQuestion.mock.calls[0][0].pages).toEqual([page(14)]);
  });

  it("adds the previous question only when the follow-up alone finds nothing", async () => {
    pickPages
      .mockResolvedValueOnce({ pages: [], byKeywords: false })
      .mockResolvedValueOnce({ pages: [page(9)], byKeywords: false });
    answerDocumentQuestion.mockResolvedValue({ answer: "July.", pages: [9] });
    await askDocument({
      ...base,
      question: "And when does that start?",
      history: [{ role: "user", content: "Is there a fuel surcharge?" }],
    });
    expect(pickPages.mock.calls.map((c) => c[0].question)).toEqual([
      "And when does that start?",
      "Is there a fuel surcharge?\nAnd when does that start?",
    ]);
  });

  it("answers 'not found' without the answering model when no page fits", async () => {
    pickPages.mockResolvedValue({ pages: [], byKeywords: false });
    const out = await askDocument({ ...base, question: "cameras?", history: [] });
    expect(out.ok && out.pages).toEqual([]);
    expect(answerDocumentQuestion).not.toHaveBeenCalled();
  });

  it("sends a short document whole, without picking pages", async () => {
    whole = true;
    answerDocumentQuestion.mockResolvedValue({ answer: "A.", pages: [1] });
    await askDocument({ ...base, question: "q", history: [] });
    expect(pickPages).not.toHaveBeenCalled();
    expect(answerDocumentQuestion.mock.calls[0][0]).toMatchObject({ wholeDocument: true, pages: pageSet.pages });
  });

  it("reports a failed answer rather than inventing one", async () => {
    pickPages.mockResolvedValue({ pages: [page(9)], byKeywords: false });
    answerDocumentQuestion.mockResolvedValue(null);
    expect(await askDocument({ ...base, question: "q", history: [] })).toEqual({ ok: false, reason: "failed" });
  });
});
