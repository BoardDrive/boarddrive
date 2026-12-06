import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("fetchBertPeople fails open", () => {
  it("returns nothing when switched off (as every test run is)", async () => {
    const { fetchBertPeople } = await import("./bert-names");
    expect(await fetchBertPeople("Expulsion hearing for Oluwaseun Adebayo.")).toEqual([]);
  });

  it("returns nothing, rather than throwing, when the model was never downloaded", async () => {
    vi.stubEnv("PII_BERT_DISABLED", "false");
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "no-model-"));
    vi.spyOn(process, "cwd").mockReturnValue(empty);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const { fetchBertPeople } = await import("./bert-names");
    expect(await fetchBertPeople("Expulsion hearing for Oluwaseun Adebayo.")).toEqual([]);
    expect(await fetchBertPeople("Records for Aigerim Ngata.")).toEqual([]);
    // Logged once per process, not once per text — and never the text.
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).not.toMatch(/Oluwaseun|Adebayo/);
  });
});
