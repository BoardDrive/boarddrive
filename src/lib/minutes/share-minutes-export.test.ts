import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

/**
 * Who a one-way export into someone's own Drive is shared with.
 *
 * The platform admin's shadow row is a SUPERUSER in every district it has
 * acted in, with an `.invalid` address that can never be a Google account.
 * Sharing with it always fails, and the exporter was told to share by hand
 * with an address nobody can use (BOARDDRIVE-APP-K). The colleague query
 * must leave it out, as every other superuser list does.
 */

const grantFileAccessAsUser = vi.fn(async () => {});

vi.mock("@/lib/google/drive", () => ({
  grantFileAccessAsUser,
  checkUserFolderForUpload: vi.fn(),
}));
vi.mock("@/lib/google/drive-credential", () => ({
  credentialForTenant: vi.fn(),
  driveCredentialAvailable: vi.fn(async () => false),
  driveShareGranteeFor: vi.fn(),
}));
vi.mock("@/lib/google/user-drive-token", () => ({ getUserDriveAccessToken: vi.fn() }));
vi.mock("@/lib/settings", () => ({ getTenantSetting: vi.fn() }));
vi.mock("@/lib/storage/writes-to", () => ({ driveWritesEnabled: vi.fn() }));

const { shareMinutesExport } = await import("./google-doc-target-server");
const { PLATFORM_ADMIN_USER_ID } = await import("@/lib/platform-admin");

/** A db whose superuser query records its WHERE clause. */
function fakeDb(rows: { email: string }[]) {
  let where: SQL | undefined;
  const db = {
    select: () => ({
      from: () => ({
        where: (cond: SQL) => {
          where = cond;
          return Promise.resolve(rows);
        },
      }),
    }),
  };
  return { db, where: () => where };
}

describe("shareMinutesExport", () => {
  it("leaves the platform admin's shadow row out of the colleagues it shares with", async () => {
    const { db, where } = fakeDb([{ email: "colleague@example.org" }]);
    const result = await shareMinutesExport({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      db: db as any,
      accessToken: "token",
      fileId: "file-1",
      exporterId: "11111111-1111-4111-8111-111111111111",
      tenantId: null,
      tag: "[test]",
    });

    const cond = where();
    expect(cond).toBeDefined();
    const { params } = new PgDialect().sqlToQuery(cond!);
    expect(params).toContain("SUPERUSER");
    expect(params).toContain("11111111-1111-4111-8111-111111111111");
    expect(params).toContain(PLATFORM_ADMIN_USER_ID);

    expect(result.sharedWith).toEqual(["colleague@example.org"]);
    expect(grantFileAccessAsUser).toHaveBeenCalledWith("token", "file-1", "colleague@example.org", "writer");
  });
});
