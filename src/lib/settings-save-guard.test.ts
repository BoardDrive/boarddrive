import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  failedSaves,
  reportSaveState,
  resetSaveGuard,
  savesInFlight,
  settleBeforeLeaving,
  subscribeSaveState,
  unsavedEdits,
  waitForSavesToSettle,
} from "./settings-save-guard";

beforeEach(() => {
  resetSaveGuard();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  resetSaveGuard();
});

describe("reporting", () => {
  it("starts empty", () => {
    expect(savesInFlight()).toBe(false);
    expect(failedSaves()).toEqual({ count: 0, messages: [] });
  });

  it("tracks a save in flight, and clears it when the reporter goes idle", () => {
    reportSaveState("a", "saving");
    expect(savesInFlight()).toBe(true);
    reportSaveState("a", "idle");
    expect(savesInFlight()).toBe(false);
  });

  it("keeps a failure until the same reporter reports something else", () => {
    reportSaveState("a", "failed", "Could not save");
    expect(failedSaves()).toEqual({ count: 1, messages: ["Could not save"] });
    reportSaveState("a", "saving");
    expect(failedSaves().count).toBe(0); // the retry began; it is no longer "failed"
    reportSaveState("a", "idle");
    expect(failedSaves().count).toBe(0);
  });

  it("counts every failing reporter but lists each distinct reason once", () => {
    reportSaveState("a", "failed", "Offline");
    reportSaveState("b", "failed", "Offline");
    reportSaveState("c", "failed", "Folder not found");
    reportSaveState("d", "failed"); // no reason given
    expect(failedSaves()).toEqual({ count: 4, messages: ["Offline", "Folder not found"] });
  });

  it("does not notify for a repeat of the same report", () => {
    const listener = vi.fn();
    subscribeSaveState(listener);
    reportSaveState("a", "saving");
    reportSaveState("a", "saving");
    reportSaveState("a", "idle");
    reportSaveState("a", "idle"); // nothing to remove
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("stops notifying after unsubscribe", () => {
    const listener = vi.fn();
    const off = subscribeSaveState(listener);
    off();
    reportSaveState("a", "saving");
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("waitForSavesToSettle", () => {
  it("resolves at once when nothing is saving", async () => {
    await expect(waitForSavesToSettle()).resolves.toBe("settled");
  });

  it("waits for the running save, then reports settled", async () => {
    reportSaveState("a", "saving");
    const done = vi.fn();
    const p = waitForSavesToSettle(6000).then(done);
    await vi.advanceTimersByTimeAsync(1000);
    expect(done).not.toHaveBeenCalled();
    reportSaveState("a", "idle");
    await p;
    expect(done).toHaveBeenCalled();
  });

  it("settles when the save ends in a failure, and the failure is still there to ask about", async () => {
    reportSaveState("a", "saving");
    const p = waitForSavesToSettle(6000);
    reportSaveState("a", "failed", "Offline");
    await expect(p).resolves.toBe("settled");
    expect(failedSaves().messages).toEqual(["Offline"]);
  });

  it("waits for every running save, not just the first to finish", async () => {
    reportSaveState("a", "saving");
    reportSaveState("b", "saving");
    let result: string | null = null;
    const p = waitForSavesToSettle(6000).then((r) => (result = r));
    reportSaveState("a", "idle");
    await vi.advanceTimersByTimeAsync(10);
    expect(result).toBeNull();
    reportSaveState("b", "idle");
    await p;
    expect(result).toBe("settled");
  });

  it("gives up after the timeout and says a save is still going", async () => {
    reportSaveState("a", "saving");
    const p = waitForSavesToSettle(6000);
    await vi.advanceTimersByTimeAsync(6000);
    await expect(p).resolves.toBe("timeout");
    expect(savesInFlight()).toBe(true);
  });

  it("leaves no listener behind once it resolves", async () => {
    reportSaveState("a", "saving");
    const p = waitForSavesToSettle(6000);
    reportSaveState("a", "idle");
    await p;
    const listener = vi.fn();
    subscribeSaveState(listener);
    reportSaveState("b", "saving");
    expect(listener).toHaveBeenCalledTimes(1); // only ours
  });
});

describe("settleBeforeLeaving", () => {
  it("answers at once, without announcing a wait, when nothing is running or failed", async () => {
    const onWaiting = vi.fn();
    await expect(settleBeforeLeaving({ onWaiting })).resolves.toEqual({ count: 0, messages: [], unsaved: 0 });
    expect(onWaiting).not.toHaveBeenCalled();
  });

  it("reports a failure that is already there without waiting", async () => {
    reportSaveState("a", "failed", "Offline");
    const onWaiting = vi.fn();
    await expect(settleBeforeLeaving({ onWaiting })).resolves.toEqual({ count: 1, messages: ["Offline"], unsaved: 0 });
    expect(onWaiting).not.toHaveBeenCalled();
  });

  it("announces the wait, then reports success when the running save works", async () => {
    reportSaveState("a", "saving");
    const onWaiting = vi.fn();
    const p = settleBeforeLeaving({ onWaiting });
    expect(onWaiting).toHaveBeenCalledTimes(1);
    reportSaveState("a", "idle");
    await expect(p).resolves.toEqual({ count: 0, messages: [], unsaved: 0 });
  });

  it("reports the failure when the running save fails", async () => {
    reportSaveState("a", "saving");
    const p = settleBeforeLeaving();
    reportSaveState("a", "failed", "Folder not found");
    await expect(p).resolves.toEqual({ count: 1, messages: ["Folder not found"], unsaved: 0 });
  });

  it("does not hold the modal shut forever: after the timeout it answers with what it has", async () => {
    reportSaveState("a", "saving");
    reportSaveState("b", "failed", "Offline");
    const p = settleBeforeLeaving({ timeoutMs: 3000 });
    await vi.advanceTimersByTimeAsync(3000);
    await expect(p).resolves.toEqual({ count: 1, messages: ["Offline"], unsaved: 0 });
  });
});

describe("unsaved edits (panels with an explicit Save button)", () => {
  it("counts a panel with unsaved edits, separately from a failed save", () => {
    reportSaveState("a", "unsaved");
    expect(unsavedEdits()).toBe(1);
    expect(failedSaves().count).toBe(0);
    expect(savesInFlight()).toBe(false);
  });

  it("clears when the edits are saved or put back", () => {
    reportSaveState("a", "unsaved");
    reportSaveState("a", "idle");
    expect(unsavedEdits()).toBe(0);
  });

  it("does not make the modal wait: unsaved is not a save in flight", async () => {
    reportSaveState("a", "unsaved");
    const onWaiting = vi.fn();
    await expect(settleBeforeLeaving({ onWaiting })).resolves.toEqual({ count: 0, messages: [], unsaved: 1 });
    expect(onWaiting).not.toHaveBeenCalled();
  });

  it("reports unsaved edits and a failed save side by side", async () => {
    reportSaveState("edits", "unsaved");
    reportSaveState("save", "failed", "Offline");
    await expect(settleBeforeLeaving()).resolves.toEqual({ count: 1, messages: ["Offline"], unsaved: 1 });
  });

  it("still waits for a running save, then reports what is left unsaved", async () => {
    reportSaveState("edits", "unsaved");
    reportSaveState("save", "saving");
    const p = settleBeforeLeaving();
    reportSaveState("save", "failed", "Folder not found");
    await expect(p).resolves.toEqual({ count: 1, messages: ["Folder not found"], unsaved: 1 });
  });
});
