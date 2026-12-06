import { describe, expect, it } from "vitest";
import type { AttachmentOutcome, AttachmentSkipReason } from "./attachment-rules";
import { buildProvenanceNote } from "./note";

const AT = new Date("2026-08-27T19:04:00Z");

const added = (name: string): AttachmentOutcome => ({ name, status: "added", attachmentId: "a-1" });
const skipped = (name: string, reason: AttachmentSkipReason): AttachmentOutcome => ({
  name,
  status: "skipped",
  reason,
});

const base = {
  senderEmail: "dan@lincolnhs.example",
  senderName: "Dan Rivera",
  body: "Add student achievement data to Discussion",
};

describe("buildProvenanceNote", () => {
  it("records who sent it, when, and what they wrote", () => {
    const note = buildProvenanceNote(base, AT);
    expect(note).toContain("Dan Rivera");
    expect(note).toContain("dan@lincolnhs.example");
    expect(note).toContain("August 27, 2026");
    expect(note).toContain("Add student achievement data to Discussion");
    expect(note).toContain("Draft — not yet reviewed");
  });

  it("falls back to the address when the email carried no display name", () => {
    const note = buildProvenanceNote({ ...base, senderName: null }, AT);
    expect(note).toContain("dan@lincolnhs.example");
  });

  it("names the files that were not stored, with why, and says plainly they are not here", () => {
    const note = buildProvenanceNote(
      {
        ...base,
        attachments: [
          skipped("Q3 Budget.xlsx", "too_large"),
          skipped("setup.exe", "unsupported_type"),
        ],
      },
      AT
    );
    expect(note).toContain("Q3 Budget.xlsx (too large to take by email");
    expect(note).toContain("setup.exe (not a type BoardDrive accepts");
    expect(note).toContain("NOT attached here");
    expect(note).toContain("ask the sender to upload them");
  });

  it("says files that were stored are under Attachments and board-only, without repeating their names", () => {
    // The stored name has had personal information scrubbed out of it. The
    // sender's own name for the file is exactly what that scrubbing removes, so
    // it must not come back through the note.
    const note = buildProvenanceNote(
      { ...base, attachments: [added("Ellery_Marcus_referral.pdf"), added("memo.pdf")] },
      AT
    );
    expect(note).toContain("2 files came with that email");
    expect(note).toContain("under Attachments");
    expect(note).toContain("board-only");
    expect(note).not.toContain("Ellery_Marcus_referral.pdf");
    expect(note).not.toContain("NOT attached here");
  });

  it("says a description is being written by AI when a job was started — and only then", () => {
    const withAi = buildProvenanceNote(
      { ...base, attachments: [{ name: "a.pdf", status: "added", attachmentId: "a1", ai: true }] },
      AT
    );
    expect(withAi).toContain("written by AI");
    expect(withAi).toContain("personal information removed");

    const without = buildProvenanceNote({ ...base, attachments: [added("a.pdf")] }, AT);
    expect(without).not.toContain("AI");
  });

  it("handles a mix: stored files are counted, unstored ones are named", () => {
    const note = buildProvenanceNote(
      { ...base, attachments: [added("a.pdf"), skipped("b.exe", "unsupported_type")] },
      AT
    );
    expect(note).toContain("A file came with that email");
    expect(note).toContain("b.exe");
  });

  it("truncates a long list of unstored files rather than printing all of it", () => {
    const attachments = Array.from({ length: 14 }, (_, i) => skipped(`file-${i + 1}.pdf`, "too_many"));
    const note = buildProvenanceNote({ ...base, attachments }, AT);
    expect(note).toContain("file-10.pdf");
    expect(note).not.toContain("file-11.pdf");
    expect(note).toContain("and 4 more");
  });

  it("tells a reader to check when the note was written before the files were done", () => {
    const note = buildProvenanceNote({ ...base, attachments: [skipped("a.pdf", "pending")] }, AT);
    expect(note).toContain("check the item");
  });

  it("says nothing about attachments when there were none", () => {
    expect(buildProvenanceNote(base, AT)).not.toContain("attached here");
    expect(buildProvenanceNote({ ...base, attachments: [] }, AT)).not.toContain("attached here");
    expect(buildProvenanceNote(base, AT)).not.toContain("Attachments");
  });

  it("escapes values that came off the email", () => {
    // A filename is attacker-controlled text landing in HTML a board member
    // reads. Escaping is what makes a file named `<b>Q3</b>.pdf` display as
    // its own name instead of as bold text.
    const note = buildProvenanceNote(
      {
        ...base,
        senderName: "<script>alert(1)</script>",
        body: "Add <img src=x onerror=alert(1)> to consent",
        attachments: [skipped("<b>Q3</b>.pdf", "too_large")],
      },
      AT
    );
    expect(note).not.toContain("<script>");
    expect(note).not.toContain("<img");
    expect(note).not.toContain("<b>Q3</b>.pdf");
    // The characters the sender typed are still quoted back — escaped, so they
    // read as text rather than running as markup.
    expect(note).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(note).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(note).toContain("&lt;b&gt;Q3&lt;/b&gt;.pdf");
  });

  it("caps a runaway note", () => {
    const note = buildProvenanceNote({ ...base, body: "x".repeat(2000) }, AT);
    expect(note).toContain("x".repeat(500));
    expect(note).not.toContain("x".repeat(501));
  });
});
