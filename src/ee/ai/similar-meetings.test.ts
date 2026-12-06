import { describe, expect, it } from "vitest";
import { meetingSimilarity, pickSimilarMeetings } from "./similar-meetings";

const board = ["Call to Order", "Consent Agenda", "Action Items", "Adjournment"];
const committee = ["Welcome", "Budget Review", "Public Comment"];

describe("pickSimilarMeetings", () => {
  const current = { title: "Regular Board Meeting - September 17", sectionTitles: board };

  it("ignores dates and the word meeting when comparing titles", () => {
    expect(
      meetingSimilarity(current, { title: "Regular Board Meeting 8/20", sectionTitles: board })
    ).toBe(1);
  });

  it("skips committee meetings and takes the latest similar ones", () => {
    const picked = pickSimilarMeetings(
      current,
      [
        { id: "c", title: "Finance Committee Meeting", date: "2026-09-10", sectionTitles: committee },
        { id: "a", title: "Regular Board Meeting", date: "2026-08-20", sectionTitles: board },
        { id: "b", title: "Board Meeting", date: "2026-07-16", sectionTitles: board },
        { id: "d", title: "Regular Board Meeting", date: "2026-06-18", sectionTitles: board },
        { id: "e", title: "Regular Board Meeting", date: "2026-05-21", sectionTitles: board },
      ],
      3
    );
    expect(picked.map((m) => m.id)).toEqual(["a", "b", "d"]);
  });

  it("does not pad with dissimilar meetings", () => {
    const picked = pickSimilarMeetings(
      current,
      [{ id: "c", title: "Finance Committee Meeting", date: "2026-09-10", sectionTitles: committee }],
      3
    );
    expect(picked).toEqual([]);
  });

  it("falls back to agenda layout when the title says nothing", () => {
    expect(
      meetingSimilarity({ title: "Meeting", sectionTitles: board }, { title: "Sept 3 Meeting", sectionTitles: board })
    ).toBe(1);
  });

  it("treats a Committee of the Whole as a different kind of meeting from a regular one", () => {
    const regular = {
      title: "Regular Meeting",
      sectionTitles: [
        "1. Opening of Meeting - 6:30 PM", "2. Executive Session (Closed)", "3. Open Session - 7:30 PM",
        "4. Public Comment", "5. Reports", "6. Consent Agenda", "7. Discussion Items",
        "8. Action Items", "9. Adjournment",
      ],
    };
    const regularOlder = {
      title: "Regular School Board Meeting",
      sectionTitles: [
        "Meeting Agenda", "1. Opening of Meeting", "2. Executive Session", "3. Open Session",
        "4. Public Comment", "5. Committee Reports", "6. Superintendent's Reports", "7. Consent Agenda",
        "8. Discussion Items", "9. Action Items", "10. Adjournment", "Other Attachments",
      ],
    };
    const cotw = {
      title: "Regular School Board Meeting - Committee of the Whole",
      sectionTitles: [
        "Meeting Agenda", "1. Opening of Meeting", "2. Open Session", "3. Public Comment",
        "4. Consent Agenda", "5. Committee of the Whole", "6. Adjournment",
      ],
    };
    expect(meetingSimilarity(regular, regularOlder)).toBeGreaterThan(0.7);
    expect(meetingSimilarity(regular, cotw)).toBeLessThan(0.45);
  });
});
