import { describe, expect, it } from "vitest";
import { displayModelName, estimateCostUsd, formatCostUsd } from "./ai-pricing";

/**
 * The whole risk in this module is a confident wrong number appearing under an
 * answer, so most of these assertions are about it declining to answer.
 */
describe("estimateCostUsd", () => {
  it("prices a call from the model's list rate", () => {
    // Haiku 4.5 at $1/M in, $5/M out.
    const usd = estimateCostUsd("anthropic/claude-haiku-4.5", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    expect(usd).toBe(6);
  });

  it("says nothing about a model it has no price for", () => {
    // A district pointing aiModelCommand at something new must produce a
    // missing figure, never a wrong one.
    expect(
      estimateCostUsd("someprovider/brand-new-model", {
        inputTokens: 900,
        outputTokens: 40,
      })
    ).toBeNull();
  });

  it("treats absent usage as unknown rather than free", () => {
    expect(estimateCostUsd("anthropic/claude-haiku-4.5", {})).toBeNull();
    expect(
      estimateCostUsd("anthropic/claude-haiku-4.5", { inputTokens: 0, outputTokens: 0 })
    ).toBeNull();
  });

  it("counts output at its own higher rate", () => {
    const input = estimateCostUsd("anthropic/claude-sonnet-4.6", { inputTokens: 1000 });
    const output = estimateCostUsd("anthropic/claude-sonnet-4.6", { outputTokens: 1000 });
    expect(output).toBeGreaterThan(input!);
  });

  it("prices the standard tier of a listed OpenAI model", () => {
    // $0.20/$1.20 per M — the plain model id, not the pricier "-fast" tier.
    const usd = estimateCostUsd("openai/gpt-5.6-luna", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    });
    expect(usd).toBe(1.4);
  });

  it("falls back to unknown for a model id this table doesn't list", () => {
    // Speed is a gateway.speed provider option on the same id, not a
    // different model string — "-fast" is not something aiModelCommand
    // would actually be set to. This just confirms the ordinary unknown-id
    // path still holds for a string shaped like one.
    expect(
      estimateCostUsd("openai/gpt-5.6-luna-fast", { inputTokens: 1000, outputTokens: 1000 })
    ).toBeNull();
  });
});

describe("formatCostUsd", () => {
  it("never renders a real cost as $0.00", () => {
    expect(formatCostUsd(0.0000012)).toBe("<$0.0001");
  });

  it("keeps sub-cent prices legible", () => {
    expect(formatCostUsd(0.00042)).toBe("$0.0004");
  });

  it("falls back to ordinary money above a cent", () => {
    expect(formatCostUsd(1.5)).toBe("$1.50");
  });
});

describe("displayModelName", () => {
  it("drops the provider routing prefix", () => {
    expect(displayModelName("anthropic/claude-haiku-4.5")).toBe("claude-haiku-4.5");
  });

  it("leaves a bare id alone", () => {
    expect(displayModelName("stub-model")).toBe("stub-model");
  });
});
