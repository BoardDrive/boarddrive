import { describe, expect, it } from "vitest";
import { buildMinutesModeDocx } from "./minutes-mode-docx";
import type { MinutesModeSection } from "./minutes-mode-docx";

/**
 * The recorded time reaches the minutes, which are the public body's official
 * record — so these assert on the rendered file, not on the builder. The
 * failure worth catching is a time that prints when it shouldn't: one first
 * entered during next-morning review says when it was typed, not when the
 * board voted, and the minutes are the last place to blur that.
 */
async function documentXml(buf: Buffer): Promise<string> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buf);
  return zip.file("word/document.xml")!.async("string");
}

const MEMBERS = { u1: "Rosa Alvarez", u2: "Dale Brandt", u3: "Joan Hoffman" };
const MEETING_DATE = "2026-09-14";

// 6:04 PM and 6:11 PM on the meeting date, America/Chicago (UTC-5 in September).
const ROLL_CALL_AT = "2026-09-14T23:04:00.000Z";
const MOTION_AT = "2026-09-14T23:11:00.000Z";
// 9:12 AM the NEXT morning — the review-pass case.
const NEXT_MORNING = "2026-09-15T14:12:00.000Z";

function sections(over: {
  rollCallVotedAt?: string | null;
  motionVotedAt?: string | null;
}): MinutesModeSection[] {
  return [
    {
      title: "1. Opening",
      notesHtml: "",
      descriptionHtml: "",
      motionText: "",
      recommendedAction: "",
      motionByUserId: null,
      secondedByUserId: null,
      votes: {},
      motionResult: null,
      votedAt: null,
      items: [
        {
          title: "A. Roll Call",
          notesHtml: "",
          descriptionHtml: "",
          motionText: "",
          recommendedAction: "",
          recommendedActionType: "ROLL_CALL",
          motionByUserId: null,
          secondedByUserId: null,
          votes: { u1: "present", u2: "present", u3: "absent" } as never,
          motionResult: null,
          votedAt: over.rollCallVotedAt ?? null,
        },
        {
          title: "C. Approval of Minutes",
          notesHtml: "",
          descriptionHtml: "",
          motionText: "Move to approve the August minutes as corrected.",
          recommendedAction: "",
          recommendedActionType: "MOTION",
          motionByUserId: "u2",
          secondedByUserId: "u3",
          votes: { u1: "yes", u2: "yes", u3: "yes" },
          motionResult: "CARRIED",
          votedAt: over.motionVotedAt ?? null,
        },
      ],
    },
  ];
}

function build(over: Parameters<typeof sections>[0]) {
  return buildMinutesModeDocx({
    districtName: "Example CUSD 1",
    meetingTitle: "Regular Board Meeting",
    meetingDate: MEETING_DATE,
    memberNames: MEMBERS,
    sections: sections(over),
  });
}

describe("recorded times in the minutes draft", () => {
  it("says when roll call was taken", async () => {
    const xml = await documentXml(await build({ rollCallVotedAt: ROLL_CALL_AT }));
    expect(xml).toContain("Roll call taken at 6:04 PM.");
  });

  it("says when a motion was recorded, after the result", async () => {
    const xml = await documentXml(await build({ motionVotedAt: MOTION_AT }));
    expect(xml).toContain("Motion carried.");
    expect(xml).toContain("Recorded at 6:11 PM.");
  });

  it("prints no time at all when nothing was stamped", async () => {
    const xml = await documentXml(await build({}));
    expect(xml).not.toContain("Recorded at");
    expect(xml).not.toContain("Roll call taken at");
    // The votes themselves still print — only the time is absent.
    expect(xml).toContain("Rosa Alvarez");
  });

  // The whole reason the DOCX checks the date: a time entered the next morning
  // would otherwise read as the hour the board voted.
  it("omits a time first entered after the meeting day", async () => {
    const xml = await documentXml(
      await build({ rollCallVotedAt: NEXT_MORNING, motionVotedAt: NEXT_MORNING })
    );
    expect(xml).not.toContain("Roll call taken at");
    expect(xml).not.toContain("Recorded at");
    expect(xml).toContain("Motion carried.");
  });
});
