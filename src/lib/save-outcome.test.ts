import { describe, expect, it } from "vitest";
import { settleSave } from "./save-outcome";

describe("settleSave", () => {
  it("treats undefined as success (every save written before outcomes existed)", async () => {
    expect(await settleSave(() => undefined)).toBe(true);
    expect(await settleSave(async () => {})).toBe(true);
  });

  it("treats true as success", async () => {
    expect(await settleSave(() => true)).toBe(true);
    expect(await settleSave(async () => true)).toBe(true);
  });

  it("treats a resolved false as failure", async () => {
    expect(await settleSave(() => false)).toBe(false);
    expect(await settleSave(async () => false)).toBe(false);
  });

  it("treats a throw or rejection as failure, without rejecting itself", async () => {
    expect(
      await settleSave(() => {
        throw new Error("boom");
      }),
    ).toBe(false);
    expect(await settleSave(() => Promise.reject(new Error("boom")))).toBe(false);
  });
});
