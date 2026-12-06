import { describe, expect, it } from "vitest";
import { withoutTimestamps, type MinutesOutput } from "./minutes-shared";

describe("withoutTimestamps", () => {
  it("removes every time a model could have invented, and nothing else", () => {
    const output = {
      overallSummary: "Met.",
      agendaItems: [
        {
          title: "Consent agenda",
          timestamp: "00:35:00",
          summary: "Approved.",
          speakers: ["Chair"],
          keyPoints: [{ text: "Point", timestamp: "00:35:01" }],
          motions: [
            {
              text: "Approve the consent agenda.",
              movedBy: "Lee",
              timestamp: "00:35:04",
              voteResult: {
                result: "CARRIED",
                votesFor: 7,
                votesAgainst: 0,
                abstentions: 0,
                details: "",
                votingTimestamp: "00:35:09",
              },
            },
          ],
          followUp: [{ description: "Post it", timestamp: "00:36:00" }],
          publicComments: [{ summary: "Thanks", timestamp: "00:37:00" }],
        },
      ],
    } as unknown as MinutesOutput;

    const cleaned = withoutTimestamps(output);
    expect(JSON.stringify(cleaned)).not.toMatch(/\d\d:\d\d:\d\d/);
    const item = cleaned.agendaItems[0];
    expect(item.motions[0].movedBy).toBe("Lee");
    expect(item.motions[0].voteResult?.votesFor).toBe(7);
    expect(item.summary).toBe("Approved.");
    expect(cleaned.overallSummary).toBe("Met.");
  });
});
