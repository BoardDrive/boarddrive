import { beforeEach, describe, expect, it, vi } from "vitest";

const where = vi.fn(async () => undefined);
const set = vi.fn((_v: Record<string, unknown>) => ({ where }));
const update = vi.fn(() => ({ set }));
vi.mock("@/lib/db/tenant-db", () => ({ getTenantDb: async () => ({ update }) }));

const { addDisclosureModels } = await import("./disclosure-log");

beforeEach(() => vi.clearAllMocks());

describe("addDisclosureModels", () => {
  it("writes one update per model, so steps that finish together cannot overwrite each other", async () => {
    await addDisclosureModels("row-1", { provider: "gateway", model: "model-a, model-b" }, "tenant-1");
    expect(update).toHaveBeenCalledTimes(2);
    expect(set.mock.calls.every((c) => c[0].provider === "gateway")).toBe(true);
  });

  it("does nothing without a row or a dispatch", async () => {
    await addDisclosureModels(null, { provider: "gateway", model: "m" });
    await addDisclosureModels("row-1", null);
    expect(update).not.toHaveBeenCalled();
  });

  it("never throws when the write fails", async () => {
    where.mockRejectedValueOnce(new Error("db down"));
    await expect(
      addDisclosureModels("row-1", { provider: "gateway", model: "m" })
    ).resolves.toBeUndefined();
  });
});
