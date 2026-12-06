import { describe, expect, it } from "vitest";
import {
  confirmLabelFor,
  planRows,
  skippedRowKeys,
  stepsForSelection,
} from "./selection";
import type { PlanStep } from "./types";

const createFour: PlanStep = {
  command: "create_meeting",
  summary: "Create **4 meetings**",
  args: {
    title: "Facility Committee Meeting",
    dates: ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"],
    time: "18:00",
    location: "District Office",
    meetingType: "SPECIAL",
  },
};

/** A plan whose second step hangs off the meeting the first one creates. */
const chained: PlanStep[] = [
  {
    command: "create_meeting",
    summary: "Create **Regular Board Meeting** on December 5",
    args: { title: "Regular Board Meeting", dates: ["2026-12-05"], time: "18:00", location: "Office" },
  },
  {
    command: "add_section",
    summary: "Add a section called **Action** to it.",
    args: { title: "Action", meetingFromStep: 0 },
  },
];

const none = new Set<string>();

describe("planRows", () => {
  it("gives one row per date when a single step creates several meetings", () => {
    const rows = planRows([createFour]);
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r.date)).toEqual([
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
    ]);
    expect(rows.every((r) => r.stepIndex === 0)).toBe(true);
    expect(rows[0].text).toContain("Facility Committee Meeting");
  });

  it("gives one row per step otherwise", () => {
    const rows = planRows(chained);
    expect(rows.map((r) => r.stepIndex)).toEqual([0, 1]);
    expect(rows.map((r) => r.text)).toEqual(chained.map((s) => s.summary));
  });

  it("keeps a one-date create as a single row", () => {
    expect(planRows([chained[0]])).toHaveLength(1);
  });
});

describe("skippedRowKeys", () => {
  it("skips exactly what was unticked, for dates", () => {
    const rows = planRows([createFour]);
    const skipped = skippedRowKeys(rows, [createFour], new Set([rows[1].key]));
    expect([...skipped]).toEqual([rows[1].key]);
  });

  it("also skips a step that hangs off a step that was unticked", () => {
    const rows = planRows(chained);
    const skipped = skippedRowKeys(rows, chained, new Set([rows[0].key]));
    expect(skipped.has(rows[1].key)).toBe(true);
  });

  it("leaves the meeting alone when only the dependent step is unticked", () => {
    const rows = planRows(chained);
    const skipped = skippedRowKeys(rows, chained, new Set([rows[1].key]));
    expect(skipped.has(rows[0].key)).toBe(false);
  });
});

describe("stepsForSelection", () => {
  it("narrows the dates and rewrites the sentence to match", () => {
    const rows = planRows([createFour]);
    const skipped = new Set([rows[1].key, rows[3].key]);
    const steps = stepsForSelection([createFour], rows, skipped);
    expect(steps).toHaveLength(1);
    expect(steps[0].args.dates).toEqual(["2026-12-01", "2026-12-03"]);
    expect(steps[0].summary).toContain("2 meetings");
    expect(steps[0].summary).not.toContain("December 2");
    // The proposal itself is never mutated — it is still what was shown.
    expect(createFour.args.dates).toHaveLength(4);
  });

  it("uses the singular wording when one date is left", () => {
    const rows = planRows([createFour]);
    const steps = stepsForSelection(
      [createFour],
      rows,
      new Set([rows[0].key, rows[1].key, rows[2].key])
    );
    expect(steps[0].args.dates).toEqual(["2026-12-04"]);
    expect(steps[0].summary).toContain("Create **Facility Committee Meeting**");
  });

  it("passes an untouched plan through unchanged", () => {
    const rows = planRows(chained);
    expect(stepsForSelection(chained, rows, none)).toEqual(chained);
  });

  it("returns nothing when every row is unticked", () => {
    const rows = planRows([createFour]);
    expect(stepsForSelection([createFour], rows, new Set(rows.map((r) => r.key)))).toEqual([]);
  });

  it("renumbers meetingFromStep when an earlier step is dropped", () => {
    const three: PlanStep[] = [
      { command: "add_section", summary: "Add **Consent**", args: { meetingId: "m1", title: "Consent" } },
      ...chained,
    ];
    // Steps 1 and 2 of the plan, with the leading section dropped: the
    // dependency has to follow the meeting to its new index.
    const rows = planRows(three);
    const steps = stepsForSelection(three, rows, new Set([rows[0].key]));
    expect(steps).toHaveLength(2);
    expect(steps[0].command).toBe("create_meeting");
    expect(steps[1].args.meetingFromStep).toBe(0);
  });

  it("drops a dependent along with the step it needs", () => {
    const rows = planRows(chained);
    const skipped = skippedRowKeys(rows, chained, new Set([rows[0].key]));
    expect(stepsForSelection(chained, rows, skipped)).toEqual([]);
  });
});

describe("confirmLabelFor", () => {
  it("keeps the server's label while nothing is skipped", () => {
    const rows = planRows([createFour]);
    expect(confirmLabelFor(rows, none, "Create 4 meetings")).toBe("Create 4 meetings");
  });

  it("counts only what is still ticked", () => {
    const rows = planRows([createFour]);
    expect(confirmLabelFor(rows, new Set([rows[0].key]), "Create 4 meetings")).toBe(
      "Create 3 meetings"
    );
    expect(
      confirmLabelFor(rows, new Set([rows[0].key, rows[1].key, rows[2].key]), "Create 4 meetings")
    ).toBe("Create meeting");
  });

  it("counts steps for a mixed plan", () => {
    const rows = planRows(chained);
    expect(confirmLabelFor(rows, new Set([rows[1].key]), "Do all 2")).toBe("Do the 1 step");
  });
});
