import { beforeEach, describe, expect, it, vi } from "vitest";

// The real redactor, without a database: no deny/allow lists, no roster.
vi.mock("@/lib/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings")>()),
  getPlatformSetting: async () => null,
}));

// One stored PDF; the tests choose its pages.
let pdfPages: { num: number; text: string }[] = [];
vi.mock("@/lib/db/tenant-db", () => ({
  getTenantDb: async (tenantId?: string) => {
    // The redactor's roster lookup has no tenant; find_in_document passes one.
    if (!tenantId) throw new Error("no tenant in tests");
    return {
      query: {
        attachments: {
          findFirst: async () => ({ storageKey: "tenants/t1/a.pdf", storageProvider: "neon", driveFileId: null }),
        },
      },
    };
  },
}));
vi.mock("@/lib/storage/file-ref", () => ({ fileRef: () => ({ kind: "hosted", key: "tenants/t1/a.pdf" }) }));
vi.mock("@/lib/storage/files", () => ({ getFileBuffer: async () => Buffer.from("%PDF") }));
vi.mock("@/ee/policies/pdf-pages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/ee/policies/pdf-pages")>()),
  extractPdfPageTexts: async () => ({ pages: pdfPages, totalPages: pdfPages.length }),
}));
const recordAiSend = vi.fn(async () => "d1");
vi.mock("@/lib/ai-privacy", () => ({ recordAiSend: (...a: unknown[]) => recordAiSend(...(a as [])) }));
const checkDocumentPages = vi.fn();
vi.mock("@/ee/ai", () => ({ checkDocumentPages: (...a: unknown[]) => checkDocumentPages(...a) }));

import { findInDocument } from "./document-search";
import { choosePages, redactPages } from "@/ee/documents/document-pages";
import { batchPages, buildPageCheckRequest, parsePageCheckResponse } from "@/ee/ai/page-rank-shared";

describe("page check request", () => {
  it("asks one yes/no (noul) question per page", () => {
    const req = buildPageCheckRequest({
      question: "How can the contract be terminated?",
      fileName: "contract.pdf",
      pages: [
        { num: 1, text: "Parties" },
        { num: 12, text: "Termination with 90 days notice" },
      ],
    });
    expect(Object.keys(req.questions)).toEqual(["p1", "p12"]);
    expect(req.questions.p12.type).toBe("noul");
    expect(req.questions.p12.instructions).toContain("Termination with 90 days notice");
    expect(req.state).toEqual({ question: "How can the contract be terminated?", document: "contract.pdf" });
  });

  it("batches pages under Jev's size limits", () => {
    const batches = batchPages(Array.from({ length: 45 }, (_, i) => i + 1));
    expect(batches.map((b) => b.length)).toEqual([20, 20, 5]);
  });

  it("reads each page's noul and ignores pages it did not ask about", () => {
    const scores = parsePageCheckResponse(
      { answers: { p1: { type: "noul", noul: 0.1 }, p12: { type: "noul", noul: 0.9 }, p99: { noul: 1 } } },
      [1, 12]
    );
    expect([...scores!]).toEqual([
      [1, 0.1],
      [12, 0.9],
    ]);
    expect(parsePageCheckResponse({ answers: {} }, [1])).toBeNull();
  });
});

describe("choosePages", () => {
  it("returns nothing when no page is likely to answer", () => {
    expect(choosePages(new Map([[3, 0.3], [4, 0.1]]))).toEqual([]);
  });

  it("returns the likely pages, best first, at most three", () => {
    expect(
      choosePages(new Map([[4, 0.6], [12, 0.95], [13, 0.7], [20, 0.55], [30, 0.2]]))
    ).toEqual([12, 13, 4]);
  });
});

describe("redactPages", () => {
  it("redacts every page and keeps them apart, page numbers intact", async () => {
    const pages = await redactPages([
      { num: 3, text: "Call Jordan Ellery at 630-555-0142 about the bus routes." },
      { num: 12, text: "Either party may terminate with 90 days notice. SSN 123-45-6789." },
    ]);
    expect(pages.map((p) => p.num)).toEqual([3, 12]);
    expect(pages[0].text).not.toContain("630-555-0142");
    expect(pages[1].text).toContain("terminate with 90 days notice");
    expect(pages[1].text).not.toContain("123-45-6789");
    expect(pages.some((p) => p.text.includes("--- PAGE"))).toBe(false);
  });
});

describe("findInDocument", () => {
  const attachment = (id: string, searchable = true) => ({
    id,
    fileName: `contract-${id}.pdf`,
    description: null,
    summary: null,
    boardOnly: false,
    searchable,
  });
  const agenda = (att: ReturnType<typeof attachment>) => ({
    meetingTitle: "Regular",
    status: "PUBLISHED",
    date: "2026-10-06",
    time: "",
    location: "",
    sections: [
      {
        title: "3. Finance",
        items: [
          {
            id: "i1",
            ref: "3-A",
            title: "Transportation Contract",
            description: "",
            recommendedAction: "",
            privateNote: null,
            boardSummary: null,
            attachments: [att],
          },
        ],
      },
    ],
  });
  // Each test gets its own attachment id, so the page cache never carries over.
  const run = (id: string, question: string, searchable = true) =>
    findInDocument({
      tenantId: "t1",
      meetingId: "m1",
      callerUserId: "u1",
      agenda: agenda(attachment(id, searchable)),
      rawArgs: JSON.stringify({ item: "3-A", question }),
    }).then((out) => JSON.parse(out));

  beforeEach(() => {
    checkDocumentPages.mockReset();
    recordAiSend.mockClear();
  });

  it("hands a short document to the voice model whole, without the decision model", async () => {
    pdfPages = [
      { num: 1, text: "Agreement between the District and Acme Transit." },
      { num: 2, text: "Either party may terminate with 90 days written notice." },
    ];
    const out = await run("short", "how do we get out of it?");
    expect(out.found).toBe(true);
    expect(out.wholeDocument).toBe(true);
    expect(out.pages.map((p: { page: number }) => p.page)).toEqual([1, 2]);
    expect(checkDocumentPages).not.toHaveBeenCalled();
    expect(recordAiSend).toHaveBeenCalledOnce();
  });

  it("has the decision model check every page of a long one and returns the likely pages", async () => {
    pdfPages = Array.from({ length: 30 }, (_, i) => ({
      num: i + 1,
      text: `Section ${i + 1}. ${"Standard terms and conditions apply to this agreement. ".repeat(20)}`,
    }));
    checkDocumentPages.mockResolvedValue(new Map([[17, 0.92], [18, 0.4]]));
    const out = await run("long", "can we fire the bus company?");
    // Every page was offered, not a keyword shortlist.
    expect(checkDocumentPages.mock.calls[0][0].pages).toHaveLength(30);
    expect(out.found).toBe(true);
    expect(out.pages.map((p: { page: number }) => p.page)).toEqual([17]);
  });

  it("says the document doesn't cover it when no page scores well", async () => {
    pdfPages = Array.from({ length: 30 }, (_, i) => ({ num: i + 1, text: "x".repeat(900) + ` page ${i}` }));
    checkDocumentPages.mockResolvedValue(new Map([[3, 0.2]]));
    const out = await run("none", "what about field trips?");
    expect(out.found).toBe(false);
  });

  it("falls back to keywords when the decision model is unavailable, and says so", async () => {
    pdfPages = Array.from({ length: 30 }, (_, i) => ({
      num: i + 1,
      text: (i === 21 ? "Termination for cause requires notice. " : "Boilerplate text here. ").repeat(40),
    }));
    checkDocumentPages.mockResolvedValue(null);
    const out = await run("fallback", "termination notice");
    expect(out.pages[0].page).toBe(22);
    expect(out.note).toMatch(/keywords/);
  });

  it("says a scan can't be searched", async () => {
    pdfPages = [{ num: 1, text: "" }];
    const out = await run("scan", "anything");
    expect(out.found).toBe(false);
    expect(out.note).toMatch(/scanned/);
  });

  it("refuses a file that isn't searchable without reading it", async () => {
    const out = await run("blocked", "anything", false);
    expect(out.found).toBe(false);
    expect(recordAiSend).not.toHaveBeenCalled();
  });
});
