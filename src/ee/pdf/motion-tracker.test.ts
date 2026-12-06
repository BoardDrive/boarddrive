import { describe, expect, it } from "vitest";
import { inflateSync } from "zlib";
import { createMotionTrackingSheet } from "./motion-tracker";

/**
 * The motion tracking sheet is filled in by hand during the meeting, so the
 * blank "Time ______" rule has to survive a layout change silently pushing it
 * under the Notes label or off the edge of its box. Asserting on the drawn
 * page rather than the source, because that is the failure worth catching.
 */

/** Every text run pdf-lib drew, with the position it drew it at. */
function textRuns(bytes: Uint8Array): { x: number; y: number; text: string }[] {
  const buf = Buffer.from(bytes);
  const streams: string[] = [];
  let i = 0;
  while ((i = buf.indexOf("stream", i)) !== -1) {
    if (i >= 3 && buf.slice(i - 3, i + 6).toString("latin1") === "endstream") {
      i += 6;
      continue;
    }
    let start = i + 6;
    while (buf[start] === 13 || buf[start] === 10) start++;
    const end = buf.indexOf("endstream", start);
    if (end === -1) break;
    let chunk = buf.slice(start, end);
    while (chunk.length && (chunk[chunk.length - 1] === 10 || chunk[chunk.length - 1] === 13)) {
      chunk = chunk.slice(0, -1);
    }
    try {
      streams.push(inflateSync(chunk).toString("latin1"));
    } catch {
      /* not a flate stream — skip */
    }
    i = end + 9;
  }

  const runs: { x: number; y: number; text: string }[] = [];
  const re = /1 0 0 1 ([\d.]+) ([\d.]+) Tm\s*<([0-9A-Fa-f]+)> Tj/g;
  let m: RegExpExecArray | null;
  const all = streams.join("\n");
  while ((m = re.exec(all))) {
    runs.push({ x: Number(m[1]), y: Number(m[2]), text: Buffer.from(m[3], "hex").toString("latin1") });
  }
  return runs;
}

const MEMBERS = ["Rosa Alvarez", "Dale Brandt", "Marcus Delgado", "Joan Hoffman", "Eleanor Pruitt"].map(
  (name, i) => ({ id: `m${i}`, name })
);

function sheet() {
  return createMotionTrackingSheet(
    {
      id: "meet1",
      title: "Regular Board Meeting",
      date: "2026-09-14",
      sections: [
        {
          id: "s1",
          title: "1. Opening",
          motion: null,
          items: [
            { id: "i1", title: "A. Roll Call", recommendedAction: "Record attendance.", recommendedActionType: "ROLL_CALL" },
            { id: "i2", title: "C. Approval of Minutes", recommendedAction: "Move to approve.", recommendedActionType: "MOTION" },
          ],
        },
      ],
    },
    MEMBERS,
    "m4"
  );
}

describe("the blank time rule", () => {
  it("appears on both a roll-call block and a motion block", async () => {
    const runs = textRuns(await sheet());
    const times = runs.filter((r) => r.text === "Time");
    const notes = runs.filter((r) => r.text === "Notes");
    expect(notes).toHaveLength(2);
    expect(times).toHaveLength(2);
  });

  it("shares the Notes header baseline rather than starting a row of its own", async () => {
    const runs = textRuns(await sheet());
    const notesRows = runs.filter((r) => r.text === "Notes").map((r) => r.y).sort();
    const timeRows = runs.filter((r) => r.text === "Time").map((r) => r.y).sort();
    expect(timeRows).toEqual(notesRows);
  });

  it("sits clear of the Notes label and inside the page's right margin", async () => {
    const runs = textRuns(await sheet());
    for (const time of runs.filter((r) => r.text === "Time")) {
      const notes = runs.find((r) => r.text === "Notes" && r.y === time.y)!;
      // "Notes" is 5 characters of 10pt bold — nowhere near 100pt wide.
      expect(time.x - notes.x).toBeGreaterThan(60);
      // The label, then a 62pt rule and a 6pt gutter, must all fit before the
      // right margin at x=566.
      expect(time.x + 4 + 62 + 6).toBeLessThanOrEqual(566);
    }
  });
});

describe("the motion table", () => {
  it("has an Absent column beside Abstain, clear of the Notes box", async () => {
    const runs = textRuns(await sheet());
    const abstain = runs.filter((r) => r.text === "Abstain");
    const absent = runs.filter((r) => r.text === "Absent");
    // One motion block (Abstain + Absent) and one roll-call block (Absent).
    expect(abstain).toHaveLength(1);
    expect(absent).toHaveLength(2);
    const motionAbsent = absent.find((r) => r.y === abstain[0].y)!;
    expect(motionAbsent.x).toBeGreaterThan(abstain[0].x);
    const notes = runs.find((r) => r.text === "Notes" && r.y === abstain[0].y)!;
    expect(motionAbsent.x).toBeLessThan(notes.x);
  });
});
