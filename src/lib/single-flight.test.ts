import { describe, expect, it, vi } from "vitest";
import { DEFAULT_FAILURE_MESSAGE, singleFlight } from "./single-flight";

/** A promise you resolve by hand, so a test can hold an action "in flight". */
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("singleFlight", () => {
  it("returns the action's value on success", async () => {
    const run = singleFlight(async (n: number) => n * 2);
    expect(await run(21)).toEqual({ ran: true, ok: true, value: 42 });
  });

  it("refuses a second call while the first is still running", async () => {
    const gate = deferred();
    const action = vi.fn(() => gate.promise);
    const run = singleFlight(action);

    const first = run();
    const second = await run(); // same tick: a double-click
    expect(second).toEqual({ ran: false });
    expect(action).toHaveBeenCalledTimes(1);

    gate.resolve();
    expect(await first).toMatchObject({ ran: true, ok: true });
  });

  it("allows a new call once the previous one has finished", async () => {
    const action = vi.fn(async () => "x");
    const run = singleFlight(action);
    await run();
    expect(await run()).toMatchObject({ ran: true, ok: true });
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("reports a throw as a failure carrying the error's message, and frees the guard", async () => {
    const action = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("Quota exceeded"))
      .mockResolvedValueOnce("ok");
    const run = singleFlight(action);

    expect(await run()).toEqual({ ran: true, ok: false, error: "Quota exceeded" });
    // A failure must not leave the button locked.
    expect(await run()).toMatchObject({ ran: true, ok: true });
  });

  it("falls back to a generic message for a throw with no message", async () => {
    const run = singleFlight(async () => {
      throw "nope"; // not an Error
    });
    expect(await run()).toEqual({ ran: true, ok: false, error: DEFAULT_FAILURE_MESSAGE });

    const custom = singleFlight(
      async () => {
        throw new Error("");
      },
      { fallbackMessage: "Could not generate." },
    );
    expect(await custom()).toEqual({ ran: true, ok: false, error: "Could not generate." });
  });

  it("calls onStart/onEnd once per real run, in order, and not for a refused call", async () => {
    const events: string[] = [];
    const gate = deferred();
    const run = singleFlight(() => gate.promise, {
      onStart: () => events.push("start"),
      onEnd: () => events.push("end"),
    });

    const first = run();
    await run(); // refused
    expect(events).toEqual(["start"]);
    gate.resolve();
    await first;
    expect(events).toEqual(["start", "end"]);
  });

  it("calls onEnd even when the action throws", async () => {
    const onEnd = vi.fn();
    const run = singleFlight(
      async () => {
        throw new Error("x");
      },
      { onEnd },
    );
    await run();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });
});
