import { beforeEach, describe, expect, it, vi } from "vitest";

const requests: Record<string, unknown>[] = [];
let replies: unknown[] = [];

vi.mock("../ai/gateway", () => ({
  getModels: async () => ({ model: "default/model" }),
  getClient: vi.fn(async () => ({
    chat: {
      completions: {
        create: async (body: Record<string, unknown>) => {
          requests.push(JSON.parse(JSON.stringify(body)));
          return replies.shift();
        },
      },
    },
  })),
  gatewayOptions: async () => ({
    providerOptions: { gateway: { zeroDataRetention: true, disallowPromptTraining: true } },
  }),
}));
vi.mock("@/lib/settings", () => ({ getPlatformSetting: async () => null }));
vi.mock("@/lib/review/tools", () => ({
  REVIEW_TOOL_DEFINITIONS: [{ type: "function", function: { name: "run_sql" } }],
  runReviewTool: async (name: string, args: string) =>
    name === "big" ? { blob: "x".repeat(100_000) } : { ok: true, name, args: JSON.parse(args) },
}));

const { runReviewChat, MAX_STEPS, describeToolInput, toolResultText } = await import("./review-chat");
const gateway = await import("../ai/gateway");

const toolCall = (id: string, name: string, args: object) => ({
  choices: [
    {
      message: {
        content: null,
        tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
      },
    },
  ],
});
const answer = (text: string) => ({ choices: [{ message: { content: text } }] });

beforeEach(() => {
  requests.length = 0;
  replies = [];
});

describe("runReviewChat", () => {
  it("runs a tool, hands the result back, and returns the answer", async () => {
    replies = [toolCall("c1", "run_sql", { district: "lhs", sql: "select 1" }), answer("All good.")];
    const events: unknown[] = [];
    const audit: unknown[] = [];
    const out = await runReviewChat([{ role: "user", content: "check" }], {
      onEvent: (e) => events.push(e),
      onToolCall: async (r) => {
        audit.push(r);
      },
    });

    expect(out).toEqual({ text: "All good.", steps: 2 });
    expect(audit).toEqual([
      { tool: "run_sql", district: "lhs", input: "select 1", ok: true, resultBytes: expect.any(Number) },
    ]);
    expect(events.map((e) => (e as { type: string }).type)).toEqual(["tool", "tool_result", "answer"]);

    // The second request carries the tool call and its result.
    const msgs = requests[1].messages as { role: string; tool_call_id?: string; content?: string }[];
    expect(msgs.at(-2)?.role).toBe("assistant");
    expect(msgs.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1" });
    expect(JSON.parse(msgs.at(-1)!.content!)).toMatchObject({ ok: true, name: "run_sql" });
  });

  it("sends every request with zero data retention and the system prompt", async () => {
    replies = [answer("hi")];
    await runReviewChat([{ role: "user", content: "q" }], { onEvent: () => {}, onToolCall: async () => {} });
    expect(requests[0]).toMatchObject({
      model: "default/model",
      providerOptions: { gateway: { zeroDataRetention: true, disallowPromptTraining: true } },
    });
    const msgs = requests[0].messages as { role: string; content: string }[];
    expect(msgs[0].role).toBe("system");
    expect(msgs[0].content).toContain("never claim to have seen content you could not read");
    expect(msgs[0].content).toContain("column_privileges");
  });

  it("is not gated on a district: the client is opened without a tenant", async () => {
    replies = [answer("hi")];
    await runReviewChat([{ role: "user", content: "q" }], { onEvent: () => {}, onToolCall: async () => {} });
    expect(gateway.getClient).toHaveBeenLastCalledWith();
  });

  it("withholds tools on the last step, so the run always ends in an answer", async () => {
    replies = [
      ...Array.from({ length: MAX_STEPS - 1 }, (_, i) => toolCall(`c${i}`, "run_sql", { sql: "select 1" })),
      answer("Out of steps; here is what I found."),
    ];
    const out = await runReviewChat([{ role: "user", content: "q" }], {
      onEvent: () => {},
      onToolCall: async () => {},
    });
    expect(out.steps).toBe(MAX_STEPS);
    expect(requests).toHaveLength(MAX_STEPS);
    expect(requests[0]).toHaveProperty("tools");
    expect(requests[MAX_STEPS - 1]).not.toHaveProperty("tools");
  });

  it("stops the run when the audit write fails", async () => {
    replies = [toolCall("c1", "run_sql", { sql: "select 1" }), answer("never reached")];
    await expect(
      runReviewChat([{ role: "user", content: "q" }], {
        onEvent: () => {},
        onToolCall: async () => {
          throw new Error("insert failed");
        },
      })
    ).rejects.toThrow("insert failed");
    expect(requests).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("describes a tool call by its district and input", () => {
    expect(describeToolInput({ district: "lhs", sql: "select 1" })).toEqual({ district: "lhs", input: "select 1" });
    expect(describeToolInput({ path: "CLAUDE.md" })).toEqual({ district: null, input: "CLAUDE.md" });
  });

  it("cuts an oversized tool result and says so", () => {
    const text = toolResultText({ blob: "x".repeat(100_000) });
    expect(text.length).toBeLessThan(61_000);
    expect(text).toContain("[cut: the result was");
  });
});
