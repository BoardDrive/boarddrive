import { describe, expect, it } from "vitest";
import {
  AI_PROVIDER,
  noteAiDispatch,
  trackAiDispatch,
  withAiDispatchTracking,
} from "./dispatch";

/**
 * These assertions are about an audit record, so the cases that matter are the
 * ones where a naive implementation would quietly write something false: a
 * multi-model operation reported as one model, a failed send reported as no
 * send, and a model name long enough to be truncated by the column rather than
 * by us.
 */
describe("withAiDispatchTracking", () => {
  it("reports the model the provider layer actually dispatched with", async () => {
    const { result, dispatch } = await withAiDispatchTracking(async () => {
      noteAiDispatch("anthropic/claude-sonnet-4.6");
      return "summary";
    });
    expect(result).toBe("summary");
    expect(dispatch).toEqual({
      provider: AI_PROVIDER,
      model: "anthropic/claude-sonnet-4.6",
    });
  });

  it("reports every distinct model when one operation uses more than one", async () => {
    // The meeting quality review really does this: its two passes run
    // concurrently on different tiers. Naming only one of them would be wrong.
    const { dispatch } = await withAiDispatchTracking(async () => {
      await Promise.all([
        (async () => noteAiDispatch("anthropic/claude-sonnet-4.6"))(),
        (async () => noteAiDispatch("anthropic/claude-haiku-4.5"))(),
      ]);
    });
    expect(dispatch?.model).toBe(
      "anthropic/claude-sonnet-4.6, anthropic/claude-haiku-4.5"
    );
  });

  it("collapses repeat dispatches to the same model", async () => {
    const { dispatch } = await withAiDispatchTracking(async () => {
      noteAiDispatch("anthropic/claude-haiku-4.5");
      noteAiDispatch("anthropic/claude-haiku-4.5");
    });
    expect(dispatch?.model).toBe("anthropic/claude-haiku-4.5");
  });

  it("reports null when nothing reached the vendor", async () => {
    // A declined upload, or a file with no extractable text. Null is the
    // answer that leaves the row's model column empty, which is the truth.
    const { dispatch } = await withAiDispatchTracking(async () => "skipped");
    expect(dispatch).toBeNull();
  });

  it("keeps the model when the request fails after it was dispatched", async () => {
    // The content left the building. That the response never came back does
    // not un-send it, so the row still has to name where it went. This is why
    // gatewayOptions notes the model before the response is awaited.
    const { dispatch } = await withAiDispatchTracking(async () => {
      noteAiDispatch("anthropic/claude-sonnet-4.6");
      try {
        throw new Error("gateway timeout");
      } catch {
        return null;
      }
    });
    expect(dispatch?.model).toBe("anthropic/claude-sonnet-4.6");
  });

  it("truncates to the disclosure_log.model column rather than overflowing it", async () => {
    // Model ids come from a free-text platform setting, so the length is not
    // ours to assume. A rejected insert would lose the whole audit row.
    const { dispatch } = await withAiDispatchTracking(async () => {
      noteAiDispatch("a".repeat(80));
      noteAiDispatch("b".repeat(80));
    });
    expect(dispatch!.model.length).toBeLessThanOrEqual(100);
    expect(dispatch!.model.endsWith("…")).toBe(true);
  });

  it("is a no-op outside a tracking scope", async () => {
    // The provider layer calls noteAiDispatch unconditionally; it must not
    // need to know whether anyone is listening.
    expect(() => noteAiDispatch("anthropic/claude-haiku-4.5")).not.toThrow();
  });

  it("keeps concurrent operations from reading each other's models", async () => {
    const [a, b] = await Promise.all([
      withAiDispatchTracking(async () => {
        await new Promise((r) => setTimeout(r, 5));
        noteAiDispatch("anthropic/claude-sonnet-4.6");
      }),
      withAiDispatchTracking(async () => {
        noteAiDispatch("anthropic/claude-haiku-4.5");
      }),
    ]);
    expect(a.dispatch?.model).toBe("anthropic/claude-sonnet-4.6");
    expect(b.dispatch?.model).toBe("anthropic/claude-haiku-4.5");
  });
});

describe("trackAiDispatch", () => {
  it("reports the dispatch when the call fails, and rethrows", async () => {
    // The case withAiDispatchTracking cannot serve: the disclosure row was
    // written before the send, so a failure is exactly when it most needs the
    // model stamped on it.
    const seen: (string | null)[] = [];
    await expect(
      trackAiDispatch(
        async () => {
          noteAiDispatch("anthropic/claude-sonnet-4.6");
          throw new Error("gateway timeout");
        },
        (d) => {
          seen.push(d?.model ?? null);
        }
      )
    ).rejects.toThrow("gateway timeout");
    expect(seen).toEqual(["anthropic/claude-sonnet-4.6"]);
  });

  it("passes the result through untouched on success", async () => {
    const seen: (string | null)[] = [];
    const out = await trackAiDispatch(
      async () => {
        noteAiDispatch("anthropic/claude-haiku-4.5");
        return { lines: 12 };
      },
      (d) => {
        seen.push(d?.model ?? null);
      }
    );
    expect(out).toEqual({ lines: 12 });
    expect(seen).toEqual(["anthropic/claude-haiku-4.5"]);
  });

  it("reports null when the call failed before reaching the vendor", async () => {
    // Redaction throwing, the AI switch being off, a 403 on the plan check —
    // the row stands, and an empty model column truthfully says nothing left.
    const seen: (string | null)[] = [];
    await expect(
      trackAiDispatch(
        async () => {
          throw new Error("PII redaction failed");
        },
        (d) => {
          seen.push(d?.model ?? null);
        }
      )
    ).rejects.toThrow("PII redaction failed");
    expect(seen).toEqual([null]);
  });
});
