import { describe, expect, it } from "vitest";
import { parseSseChunk, splitFences } from "./review-stream";

describe("parseSseChunk", () => {
  it("parses complete events and keeps the partial tail", () => {
    const buf =
      'event: tool\ndata: {"name":"run_sql","input":"lhs"}\n\n' +
      'event: answer\ndata: {"text":"done"}\n\n' +
      'event: tool_res';
    const { events, rest } = parseSseChunk(buf);
    expect(events).toEqual([
      { event: "tool", data: { name: "run_sql", input: "lhs" } },
      { event: "answer", data: { text: "done" } },
    ]);
    expect(rest).toBe("event: tool_res");
  });

  it("skips a malformed event", () => {
    expect(parseSseChunk("event: x\ndata: {nope\n\n").events).toEqual([]);
  });
});

describe("splitFences", () => {
  it("separates prose from fenced code", () => {
    expect(splitFences("Add this:\n```sql\nCREATE INDEX x;\n```\nThen deploy.")).toEqual([
      { code: false, text: "Add this:" },
      { code: true, text: "CREATE INDEX x;" },
      { code: false, text: "Then deploy." },
    ]);
  });

  it("leaves plain text alone", () => {
    expect(splitFences("Just text")).toEqual([{ code: false, text: "Just text" }]);
  });
});
