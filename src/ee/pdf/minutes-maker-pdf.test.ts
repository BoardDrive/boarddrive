import { describe, expect, it } from "vitest";
import { aiMinutesSections, buildAiMinutesPdf, buildTranscriptPdf, type AiMinutesEntry } from "./minutes-maker-pdf";

const agenda = {
  sections: [
    { id: "s1", title: "1. Call to Order", items: [{ id: "i1", title: "A. Roll Call" }] },
    { id: "s2", title: "2. Pledge", items: [] },
    { id: "s3", title: "3. Action", items: [{ id: "i3a", title: "A. Roof bid" }, { id: "i3b", title: "B. Bus contract" }] },
  ],
};
const entry = (over: Partial<AiMinutesEntry>): AiMinutesEntry => ({
  title: "model title",
  summary: "default tier",
  speakers: [],
  keyPoints: [],
  motions: [],
  followUp: [],
  publicComments: [],
  ...over,
});

describe("aiMinutesSections", () => {
  it("puts entries in agenda order, section block first, with the agenda's titles", () => {
    const out = aiMinutesSections(
      [
        entry({ agendaItemId: "i3b", versions: { topic: "t", summary: "s", discussion: "bus full" } }),
        entry({ agendaItemId: "i1", versions: { topic: "t", summary: "s", discussion: "roll full" } }),
        entry({ sectionId: "s3", title: "3. Action" }),
        entry({ agendaItemId: "i3a", versions: null }),
      ],
      agenda,
    );
    expect(out.map((s) => s.title)).toEqual(["1. Call to Order", "3. Action"]);
    expect(out[0].entries).toMatchObject([{ title: "A. Roll Call", text: "roll full" }]);
    expect(out[1].entries.map((e) => e.title)).toEqual([null, "A. Roof bid", "B. Bus contract"]);
    // The fullest version, not the default tier.
    expect(out[1].entries[2].text).toBe("bus full");
    expect(out[1].entries[1]).toMatchObject({ text: "default tier", motionOnly: true });
  });

  it("keeps entries the agenda cannot place, at the end", () => {
    const out = aiMinutesSections([entry({ agendaItemId: "gone", title: "Old item" }), entry({ title: "Loose" })], agenda);
    expect(out).toEqual([
      expect.objectContaining({ title: "Other business", entries: [expect.objectContaining({ title: "Old item" }), expect.objectContaining({ title: "Loose" })] }),
    ]);
  });
});

const meeting = {
  title: "Regular Board Meeting",
  type: "REGULAR",
  date: "2026-11-13",
  time: "19:00",
  location: "Board Room",
  districtName: "Example District",
};

describe("PDF builders", () => {
  it("render the AI minutes and the transcript", async () => {
    const minutes = await buildAiMinutesPdf({
      meeting,
      generatedAt: new Date(2026, 10, 7, 9, 5),
      model: "test-model",
      sections: aiMinutesSections(
        [
          entry({
            agendaItemId: "i3a",
            versions: { topic: "t", summary: "s", discussion: "The board discussed the roof." },
            motions: [
              {
                text: "Move to approve the bid.",
                movedBy: "Member Alvarez",
                secondedBy: "Member Chen",
                voteResult: { result: "CARRIED", votesFor: 3, votesAgainst: 0, abstentions: 0, details: "", individualVotes: [] },
              },
            ],
            publicComments: [{ speaker: "A parent", summary: "Asked about timing." }],
            followUp: [{ description: "Send the contract", assignedTo: "Business office" }],
          }),
        ],
        agenda,
      ),
    });
    expect(minutes.subarray(0, 5).toString()).toBe("%PDF-");

    const transcript = await buildTranscriptPdf({
      meeting,
      createdAt: new Date(2026, 10, 7, 9, 5),
      lines: [
        { startMs: 5_000, endMs: 9_000, text: "Good evening.", speaker: "Chair" },
        { startMs: 14_000, endMs: 20_000, text: "Member Alvarez here." },
      ],
      offsetMs: 0,
    });
    expect(transcript.subarray(0, 5).toString()).toBe("%PDF-");
  }, 30_000);
});
