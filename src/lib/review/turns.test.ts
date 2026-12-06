import { describe, expect, it } from "vitest";
import { checkTurns, MAX_TURN_CHARS, MAX_TURNS } from "./turns";

describe("checkTurns", () => {
  it("accepts alternating text turns ending with the user's", () => {
    const messages = [
      { role: "user", content: "q1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "q2" },
    ];
    expect(checkTurns({ messages })).toEqual({ ok: true, turns: messages });
  });

  it("refuses an empty, missing or oversized conversation", () => {
    expect(checkTurns({}).ok).toBe(false);
    expect(checkTurns(null).ok).toBe(false);
    expect(checkTurns({ messages: [] }).ok).toBe(false);
    const many = Array.from({ length: MAX_TURNS + 1 }, () => ({ role: "user", content: "x" }));
    expect(checkTurns({ messages: many }).ok).toBe(false);
  });

  it("refuses a role the client may not send", () => {
    // A client must not be able to inject a system prompt or a tool result.
    for (const role of ["system", "tool", "developer"]) {
      expect(checkTurns({ messages: [{ role, content: "x" }, { role: "user", content: "q" }] }).ok).toBe(false);
    }
  });

  it("refuses blank or oversized content and a conversation ending with the assistant", () => {
    expect(checkTurns({ messages: [{ role: "user", content: "  " }] }).ok).toBe(false);
    expect(checkTurns({ messages: [{ role: "user", content: "x".repeat(MAX_TURN_CHARS + 1) }] }).ok).toBe(false);
    expect(checkTurns({ messages: [{ role: "user", content: "q" }, { role: "assistant", content: "a" }] }).ok).toBe(false);
  });
});
