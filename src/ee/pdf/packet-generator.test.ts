import { beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import type { Attachment, Meeting } from "@/lib/types";

const fetched: string[] = [];
let attachmentPdf: Buffer;

vi.mock("@/lib/storage/files", () => ({
  getFileBuffer: vi.fn(async (ref: { driveFileId: string }) => {
    fetched.push(ref.driveFileId);
    return attachmentPdf;
  }),
}));

const { generateBoardPacket, isVisible } = await import("./packet-generator");

function pdfAttachment(id: string, isPrivate = false): Attachment {
  return {
    id,
    fileName: `${id}.pdf`,
    mimeType: "application/pdf",
    driveFileId: id,
    isPrivate,
  } as unknown as Attachment;
}

// An open section holding one public item and one item marked private after
// its file was attached (so the file's own flag is still false), plus a
// closed-session section with an unflagged file.
function meeting(): Meeting {
  return {
    id: "m1",
    title: "Regular Meeting",
    type: "REGULAR",
    date: "2026-10-20",
    time: "19:00",
    location: "Board Room",
    sections: [
      {
        id: "s-open",
        title: "Consent Agenda",
        isPrivate: false,
        items: [
          { id: "i-public", title: "Approve bills", status: "DRAFT", isPrivate: false, attachments: [pdfAttachment("a-public")] },
          { id: "i-private", title: "Personnel matter", status: "DRAFT", isPrivate: true, attachments: [pdfAttachment("a-on-private-item")] },
        ],
      },
      {
        id: "s-closed",
        title: "Closed Session",
        isPrivate: true,
        items: [
          { id: "i-closed", title: "Litigation", status: "DRAFT", isPrivate: true, attachments: [pdfAttachment("a-closed")] },
        ],
      },
    ],
  } as unknown as Meeting;
}

beforeEach(async () => {
  fetched.length = 0;
  const doc = await PDFDocument.create();
  doc.addPage();
  attachmentPdf = Buffer.from(await doc.save());
});

describe("isVisible", () => {
  const open = { isPrivate: false };
  const closed = { isPrivate: true };
  const none = new Set<string>();

  it("hides an unflagged file on a private item in the public version", () => {
    expect(isVisible(open, closed, pdfAttachment("a"), false, none)).toBe(false);
  });

  it("hides an unflagged file in a private section in the public version", () => {
    expect(isVisible(closed, open, pdfAttachment("a"), false, none)).toBe(false);
  });

  it("keeps all of them in the board version", () => {
    expect(isVisible(closed, closed, pdfAttachment("a", true), true, none)).toBe(true);
  });

  it("honours exclusions in both versions", () => {
    expect(isVisible(open, open, pdfAttachment("a"), true, new Set(["a"]))).toBe(false);
  });
});

describe("generateBoardPacket public version", () => {
  for (const layout of ["appended", "interleaved"] as const) {
    it(`fetches and merges only open-session files (${layout})`, async () => {
      await generateBoardPacket(meeting(), "District", "t1", false, undefined, { layout });
      expect(fetched).toEqual(["a-public"]);
    });
  }

  it("still includes every file in the board version", async () => {
    await generateBoardPacket(meeting(), "District", "t1", true);
    expect(fetched.sort()).toEqual(["a-closed", "a-on-private-item", "a-public"]);
  });
});

// The rule, as the public agenda applies it (filterSectionsForUser in
// permissions.ts): a private SECTION shows only its heading; a private ITEM in
// an open section keeps its title but loses its content. The packet follows the
// same rule, so the two documents posted side by side agree.
describe("the generated public packet's text", () => {
  async function textOf(bytes: Uint8Array | Buffer): Promise<string> {
    const { PDFParse } = await import("pdf-parse");
    const parser = new PDFParse({ data: Buffer.from(bytes) });
    const { text } = await parser.getText();
    await parser.destroy();
    return text;
  }

  const withContent = () => {
    const m = meeting();
    const priv = m.sections[0].items[1] as unknown as Record<string, unknown>;
    priv.description = "<p>Discipline hearing for the student Zebulon Quillfeather</p>";
    priv.recommendedAction = "Expel Zebulon Quillfeather";
    priv.aiSummary = "<p>Private note about Zebulon Quillfeather</p>";
    return m;
  };

  for (const layout of ["appended", "interleaved"] as const) {
    it(`keeps a private item's title and drops its content (${layout})`, async () => {
      const text = await textOf(await generateBoardPacket(withContent(), "District", "t1", false, undefined, { layout }));
      expect(text).toContain("Approve bills");
      expect(text).toContain("Personnel matter"); // the title stays, as on the public agenda
      expect(text).not.toContain("Zebulon"); // nothing from the item's body does
    });

    it(`shows a private section as its heading alone (${layout})`, async () => {
      const text = await textOf(await generateBoardPacket(withContent(), "District", "t1", false, undefined, { layout }));
      expect(text).toContain("Closed Session");
      expect(text).not.toContain("Litigation");
    });
  }

  it("does print the item's content in the board version, so the checks above are not vacuous", async () => {
    const text = await textOf(await generateBoardPacket(withContent(), "District", "t1", true));
    expect(text).toContain("Zebulon");
    expect(text).toContain("Litigation");
  });
});
