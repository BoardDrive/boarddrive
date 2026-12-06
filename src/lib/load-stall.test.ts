import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOAD_STALL_MS, StallTimer, stallPhase } from "./load-stall";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("StallTimer", () => {
  it("fires once after the stall window with no progress", () => {
    const onStall = vi.fn();
    const timer = new StallTimer(onStall);
    timer.start();
    vi.advanceTimersByTime(LOAD_STALL_MS - 1);
    expect(onStall).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onStall).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LOAD_STALL_MS * 3);
    expect(onStall).toHaveBeenCalledTimes(1);
  });

  it("re-arms on every progress report, so a slow but moving load never stalls", () => {
    const onStall = vi.fn();
    const timer = new StallTimer(onStall);
    timer.start();
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(LOAD_STALL_MS - 1000);
      timer.progress();
    }
    expect(onStall).not.toHaveBeenCalled();
    vi.advanceTimersByTime(LOAD_STALL_MS);
    expect(onStall).toHaveBeenCalledTimes(1);
  });

  it("watches again when a stalled load resumes", () => {
    const onStall = vi.fn();
    const timer = new StallTimer(onStall);
    timer.start();
    vi.advanceTimersByTime(LOAD_STALL_MS);
    expect(onStall).toHaveBeenCalledTimes(1);
    timer.progress();
    vi.advanceTimersByTime(LOAD_STALL_MS);
    expect(onStall).toHaveBeenCalledTimes(2);
  });

  it("never fires after stop (ready, error or unmount)", () => {
    const onStall = vi.fn();
    const timer = new StallTimer(onStall);
    timer.start();
    vi.advanceTimersByTime(LOAD_STALL_MS - 1);
    timer.stop();
    vi.advanceTimersByTime(LOAD_STALL_MS * 2);
    expect(onStall).not.toHaveBeenCalled();
  });

  it("takes a custom window", () => {
    const onStall = vi.fn();
    new StallTimer(onStall, 500).start();
    vi.advanceTimersByTime(500);
    expect(onStall).toHaveBeenCalledTimes(1);
  });
});

describe("stallPhase", () => {
  it("reads no progress, or zero bytes, as no bytes yet", () => {
    expect(stallPhase(null)).toBe("no-bytes");
    expect(stallPhase({ loaded: 0, total: 1000 })).toBe("no-bytes");
  });

  it("reads some bytes as partial, including when the total is unknown", () => {
    expect(stallPhase({ loaded: 10, total: 1000 })).toBe("partial");
    expect(stallPhase({ loaded: 10, total: null })).toBe("partial");
  });

  it("reads every byte received as a render that never came", () => {
    expect(stallPhase({ loaded: 1000, total: 1000 })).toBe("all-bytes-no-render");
  });
});
