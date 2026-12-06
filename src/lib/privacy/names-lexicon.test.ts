import { describe, it, expect } from "vitest";
import { getNameDetector, warmNameDetector } from "./names";

// Its own file: the dictionary is added to compromise's one global model the
// first time getNameDetector() runs, and vitest isolates modules per file.
// BERT is off in tests (vitest.config.mts), so this is compromise + dictionary.
const found = async (text: string, roster: string[] = []) =>
  (await getNameDetector().detect(text, roster)).map((s) => text.slice(s.start, s.end));

describe("getNameDetector with the SSA/Census name dictionary", () => {
  it.each([
    ["Nwachukwu was absent 14 days in October.", "Nwachukwu"],
    ["Approve out-of-district placement for Chiamaka Nnadi at the day school.", "Chiamaka Nnadi"],
    ["re: yaretzi ibarra attendance", "yaretzi ibarra"],
  ])("finds the name compromise alone misses in %s", async (text, name) => {
    expect((await found(text)).join(" ")).toContain(name);
  });

  it.each([
    "Approve the application for the main office.",
    "Pickup and drop-off procedures for the new semester.",
    "Members of the public may comment for three minutes each.",
    "The bond referendum will appear on the May ballot.",
  ])("leaves ordinary words alone in %s", async (text) => {
    expect(await found(text)).toEqual([]);
  });

  it("still keeps roster names it now recognizes", async () => {
    const text = "Motion by Faith Okonkwo, seconded by Marisol Etxeberria.";
    expect(await found(text, ["Faith Okonkwo", "Marisol Etxeberria"])).toEqual([]);
  });

  it("warms up without the model when BERT is off, and the dictionary still works", async () => {
    expect(await warmNameDetector()).toEqual({ model: false });
    expect((await found("Nwachukwu was absent 14 days in October.")).join(" ")).toContain("Nwachukwu");
  });
});
