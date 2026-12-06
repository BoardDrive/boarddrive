import { describe, it, expect } from "vitest";
import { MissingTenantError } from "./tenant";
import { storedRefFromRow } from "./files";
import { buildStoreZip } from "./zip";

describe("storedRefFromRow", () => {
  it("throws MissingTenantError instead of constructing tenants/null/…", () => {
    expect(() =>
      storedRefFromRow(
        {
          storageKey: "tenants/t1/incoming/a.pdf",
          storageProvider: "vercel_blob",
        },
        ""
      )
    ).toThrow(MissingTenantError);
  });
});

describe("buildStoreZip", () => {
  it("embeds file names and bytes", () => {
    const zip = buildStoreZip([
      { name: "attachments/a.pdf", data: Buffer.from("%PDF-1.4") },
      { name: "minutes/b.pdf", data: Buffer.from("minutes") },
    ]);
    const asString = zip.toString("binary");
    expect(asString).toContain("attachments/a.pdf");
    expect(asString).toContain("minutes/b.pdf");
    expect(zip.subarray(0, 2).toString()).toBe("PK");
  });
});
