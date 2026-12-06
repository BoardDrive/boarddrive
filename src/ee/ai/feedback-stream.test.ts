import { describe, expect, it } from "vitest";
import {
  createFeedbackStreamParser,
  findingIdentity,
  parseFeedback,
  FEEDBACK_PASSES,
  buildPassInstruction,
} from "./feedback-shared";
import type { FeedbackCategory } from "./feedback-shared";

function finding(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "f-1",
    severity: "warning",
    category: "clarity",
    scope: { itemId: "item-1" },
    title: "Vague title",
    detail: "The title does not say what is being decided.",
    suggestedFix: "Name the contract and the vendor.",
    ...over,
  };
}

/** Feed `raw` through the parser in `size`-char chunks, as a stream would. */
function streamThrough(raw: string, size: number) {
  const parser = createFeedbackStreamParser("structure-");
  const emitted: ReturnType<typeof parser.push> = [];
  let buffer = "";
  for (let i = 0; i < raw.length; i += size) {
    buffer += raw.slice(i, i + size);
    emitted.push(...parser.push(buffer));
  }
  return { emitted, result: parser.result(buffer) };
}

describe("createFeedbackStreamParser", () => {
  const doc = JSON.stringify({
    summary: "Mostly clean, a few gaps.",
    findings: [
      finding({ id: "f-1" }),
      finding({ id: "f-2", severity: "critical", category: "compliance" }),
      finding({ id: "f-3", severity: "suggestion", category: "spelling" }),
    ],
  });

  it("emits each finding once, in order, as the buffer grows", () => {
    const { emitted, result } = streamThrough(doc, 7);
    expect(emitted.map((f) => f.id)).toEqual([
      "structure-f-1",
      "structure-f-2",
      "structure-f-3",
    ]);
    expect(result.findings).toHaveLength(3);
    expect(result.summary).toBe("Mostly clean, a few gaps.");
  });

  it("emits nothing until a finding's closing brace arrives", () => {
    const parser = createFeedbackStreamParser("wording-");
    const upToFirstDetail = doc.slice(0, doc.indexOf("The title does not"));
    expect(parser.push(upToFirstDetail)).toHaveLength(0);
    expect(parser.push(doc)).toHaveLength(3);
  });

  it("is chunk-boundary independent", () => {
    for (const size of [1, 3, 13, 64, 4096]) {
      expect(streamThrough(doc, size).emitted.map((f) => f.id)).toEqual([
        "structure-f-1",
        "structure-f-2",
        "structure-f-3",
      ]);
    }
  });

  it("does not mistake a brace inside a detail string for structure", () => {
    const tricky = JSON.stringify({
      summary: "s",
      findings: [
        finding({ detail: 'Item says {"motion": "approve"} which is not a motion.' }),
        finding({ id: "f-2" }),
      ],
    });
    expect(streamThrough(tricky, 5).emitted).toHaveLength(2);
  });

  it("keeps the findings completed before a truncation", () => {
    const cut = doc.slice(0, doc.lastIndexOf("{"));
    const { emitted } = streamThrough(cut, 11);
    expect(emitted.map((f) => f.id)).toEqual(["structure-f-1", "structure-f-2"]);
  });

  it("drops malformed findings without dropping their neighbours", () => {
    const mixed = JSON.stringify({
      summary: "s",
      findings: [
        finding({ id: "f-1" }),
        finding({ id: "f-2", severity: "catastrophic" }), // not a severity
        finding({ id: "f-3", category: "vibes" }), // not a category
        finding({ id: "f-4", detail: "" }), // no detail
        finding({ id: "f-5" }),
      ],
    });
    expect(streamThrough(mixed, 9).emitted.map((f) => f.id)).toEqual([
      "structure-f-1",
      "structure-f-5",
    ]);
  });

  it("namespaces ids so concurrent passes cannot collide", () => {
    const a = createFeedbackStreamParser("structure-");
    const b = createFeedbackStreamParser("wording-");
    // Both passes number their findings from f-1 — the prefix is what keeps
    // them distinct once the two lists are merged.
    expect(a.push(doc)[0]!.id).toBe("structure-f-1");
    expect(b.push(doc)[0]!.id).toBe("wording-f-1");
  });

  it("falls back to a positional id when the model omits one", () => {
    const noIds = JSON.stringify({
      summary: "s",
      findings: [finding({ id: undefined }), finding({ id: undefined })],
    });
    expect(streamThrough(noIds, 8).emitted.map((f) => f.id)).toEqual([
      "structure-f-1",
      "structure-f-2",
    ]);
  });

  it("agrees with a full parse of the same document", () => {
    const streamed = streamThrough(doc, 6).result;
    const complete = parseFeedback(doc, "structure-")!;
    expect(streamed.findings.map(findingIdentity)).toEqual(
      complete.findings.map(findingIdentity),
    );
    expect(streamed.summary).toBe(complete.summary);
  });

  it("survives a code-fenced response", () => {
    const fenced = "```json\n" + doc + "\n```";
    expect(streamThrough(fenced, 17).emitted).toHaveLength(3);
  });
});

describe("FEEDBACK_PASSES", () => {
  const ALL: FeedbackCategory[] = [
    "missing_info",
    "clarity",
    "motion_missing",
    "consent",
    "compliance",
    "follow_up",
    "attachment_context",
    "duplication",
    "spelling",
  ];

  it("covers every category exactly once", () => {
    const covered = FEEDBACK_PASSES.flatMap((p) => p.categories);
    expect([...covered].sort()).toEqual([...ALL].sort());
  });

  it("names its categories in the instruction it appends", () => {
    for (const pass of FEEDBACK_PASSES) {
      const instruction = buildPassInstruction(pass);
      for (const category of pass.categories) {
        expect(instruction).toContain(category);
      }
      if (pass.ceiling > 0) expect(instruction).toContain(String(pass.ceiling));
      else expect(instruction).not.toContain("Hard ceiling");
    }
  });

  it("puts the public-reader guidance in the context pass only", () => {
    const withGuidance = FEEDBACK_PASSES.filter((p) =>
      buildPassInstruction(p).includes("member of the public")
    );
    expect(withGuidance.map((p) => p.key)).toEqual(["context"]);
    const context = FEEDBACK_PASSES.find((p) => p.key === "context")!;
    expect(context.categories).toEqual(["missing_info", "clarity", "attachment_context"]);
    // The AI Summary is board-only, so the pass must not accept it as public context.
    expect(buildPassInstruction(context)).toContain("Never treat an AI Summary as evidence");
  });

  it("states the real pass count", () => {
    for (const pass of FEEDBACK_PASSES) {
      expect(buildPassInstruction(pass)).toContain(`${FEEDBACK_PASSES.length} passes`);
    }
  });

  it("keeps only spelling on the lite model", () => {
    for (const pass of FEEDBACK_PASSES) {
      if (pass.model === "lite") expect(pass.categories).toEqual(["spelling"]);
    }
  });
});
