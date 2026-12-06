import { describe, expect, it } from "vitest";
import { buildMinutesDocx, buildBriefDocx } from "./docx";
import type { MinutesOutput } from "@/ee/ai/minutes-shared";

/**
 * These two documents are the ones that leave the app — the minutes become a
 * public body's official record, the brief is emailed with instructions to
 * distribute it to the community. Asserting on the rendered bytes rather than
 * on the source, because the failure mode worth catching is a provenance line
 * that is present in the builder and absent from the file: a helper signature
 * changing, a header being swapped for a bespoke one, a section forgetting it.
 */

/** A .docx is a zip; the body text lives in word/document.xml as plain runs. */
async function documentXml(buf: Buffer): Promise<string> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buf);
  return zip.file("word/document.xml")!.async("string");
}

const MINUTES: MinutesOutput = {
  overallSummary: "The board met and did business.",
  agendaItems: [],
};

const META = {
  meetingTitle: "Regular Board Meeting",
  meetingDate: "2026-08-12",
  districtName: "Example CUSD 1",
};

describe("generated documents say what wrote them", () => {
  it("marks the minutes as an AI draft that is not yet the record", async () => {
    const xml = await documentXml(await buildMinutesDocx({ minutes: MINUTES, ...META }));
    expect(xml).toContain("Drafted by AI from the meeting transcript.");
    // The approval step is the load-bearing half: a draft that reads like a
    // record is the specific way this document goes wrong.
    expect(xml).toContain("approved by the Board");
  });

  it("repeats the notice on the motions summary page", async () => {
    // That page is its own header and gets handed around on its own.
    const xml = await documentXml(await buildMinutesDocx({ minutes: MINUTES, ...META }));
    const occurrences = xml.split("Drafted by AI from the meeting transcript.").length - 1;
    expect(occurrences).toBe(2);
  });

  it("marks the board brief as AI-drafted before it goes to the community", async () => {
    const xml = await documentXml(
      await buildBriefDocx({ briefText: "The board approved the budget.", ...META })
    );
    expect(xml).toContain("Drafted by AI from the meeting minutes.");
    expect(xml).toContain("Review for accuracy before distributing.");
  });
});
