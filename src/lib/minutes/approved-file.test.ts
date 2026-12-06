import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A meeting keeps ONE approved-minutes file. Uploading again — a corrected
 * copy, or a signed scan afterwards — must replace what was on file, not add a
 * second "APPROVED MINUTES" copy beside it. And the
 * replacement is written before the old one goes, so a failure can never leave
 * the meeting with nothing.
 */

const m = vi.hoisted(() => ({
  events: [] as string[],
  previous: [] as Record<string, unknown>[],
  inserted: [] as Record<string, unknown>[],
  deletedRows: 0,
  minutesUpdates: [] as Record<string, unknown>[],
  writesTo: "hosted" as "hosted" | "drive",
}));

vi.mock("@/lib/storage/writes-to", () => ({ getFileWritesTo: async () => m.writesTo }));
vi.mock("@/lib/storage/tenant-store", () => ({ tenantHostedStorageAvailable: async () => true }));
vi.mock("@/lib/google/drive-credential", () => ({ credentialForTenant: async () => ({}) }));
vi.mock("@/lib/google/drive-scope", () => ({ isDriveFileInTenantScope: async () => true }));
vi.mock("@/lib/google/drive", () => ({
  resolveMeetingDraftFolder: vi.fn(async () => "meeting-folder"),
  getOrCreateRecordsFolder: vi.fn(async () => "records-folder"),
  getOrCreatePublicRecordFolder: vi.fn(async () => "public-record"),
  uploadFile: vi.fn(async (_c: unknown, name: string, _m: string, _b: Buffer, folder: string) => {
    m.events.push(`upload:${folder}`);
    return { id: `drive-${folder}`, size: 3, webViewLink: null };
  }),
  deleteFile: vi.fn(async (_c: unknown, id: string) => {
    m.events.push(`trash:${id}`);
  }),
}));
vi.mock("@/lib/storage/files", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage/files")>()),
  putHostedFile: vi.fn(async () => {
    m.events.push("put");
  }),
  headHostedFile: vi.fn(async () => ({ size: 3 })),
  deleteStoredFile: vi.fn(async (ref: { key: string }) => {
    m.events.push(`delete:${ref.key}`);
  }),
}));

const { fileApprovedMinutes } = await import("./approved-file");

const TENANT = "t1";
const MEETING = { id: "m1", driveFolderId: null, date: "2026-10-14", title: "Regular Board Meeting" };

function db() {
  return {
    query: {
      minutesFiles: { findMany: async () => m.previous },
    },
    insert: () => ({
      values: (v: Record<string, unknown>) => ({
        returning: async () => {
          m.events.push("insert");
          m.inserted.push(v);
          return [{ id: "new", publicRecordDriveId: null, ...v }];
        },
        onConflictDoUpdate: async () => {
          m.minutesUpdates.push(v);
        },
      }),
    }),
    update: () => ({
      set: (v: Record<string, unknown>) => ({
        where: () => {
          const done = Object.assign(Promise.resolve(), {
            returning: async () => {
              m.minutesUpdates.push(v);
              return [{ id: "minutes-row" }];
            },
          });
          return done;
        },
      }),
    }),
    delete: () => ({
      where: async () => {
        m.events.push("delete-row");
        m.deletedRows += 1;
      },
    }),
  } as never;
}

function file(source?: Record<string, unknown>) {
  return fileApprovedMinutes({
    db: db(),
    tenantId: TENANT,
    meeting: MEETING,
    userId: "u1",
    source: (source ?? {
      kind: "bytes",
      buffer: Buffer.from("%PDF"),
      mimeType: "application/pdf",
      ext: ".pdf",
    }) as never,
  });
}

beforeEach(() => {
  m.events.length = 0;
  m.previous = [];
  m.inserted.length = 0;
  m.deletedRows = 0;
  m.minutesUpdates.length = 0;
  m.writesTo = "hosted";
});

describe("fileApprovedMinutes", () => {
  it("replaces the approved copy already on file, writing the new one first", async () => {
    m.previous = [
      {
        id: "old",
        isPrivate: false,
        storageKey: "tenants/t1/incoming/minutes/m1/u0/old.pdf",
        storageProvider: "neon",
        driveFileId: null,
      },
    ];

    await file();

    expect(m.inserted).toHaveLength(1);
    expect(m.deletedRows).toBe(1);
    // New row committed before the old file and row are removed.
    expect(m.events.indexOf("insert")).toBeLessThan(
      m.events.indexOf("delete:tenants/t1/incoming/minutes/m1/u0/old.pdf")
    );
    expect(m.events.indexOf("insert")).toBeLessThan(m.events.indexOf("delete-row"));
  });

  it("names the file as approved minutes and leaves the minutes status alone", async () => {
    await file({ kind: "hosted", storageKey: "tenants/t1/incoming/minutes/m1/u1/scan.pdf", size: 9, mimeType: "application/pdf", ext: ".pdf" });

    expect(m.inserted[0]).toMatchObject({
      fileName: "2026-10-14 - APPROVED MINUTES - Regular Board Meeting.pdf",
      storageKey: "tenants/t1/incoming/minutes/m1/u1/scan.pdf",
    });
    // The status gates who can read the in-app draft; filing must not open it.
    expect(m.minutesUpdates).toHaveLength(0);
  });

  it("keeps a private approved copy private, with no Public Record copy", async () => {
    m.writesTo = "drive";
    m.previous = [{ id: "old", isPrivate: true, driveFileId: "old-drive", publicRecordDriveId: null }];

    await file();

    expect(m.inserted[0]).toMatchObject({ isPrivate: true });
    expect(m.events).not.toContain("upload:public-record");
    expect(m.events).toContain("trash:old-drive");
  });

  it("creates the meeting's Drive folder rather than asking for a publish first", async () => {
    m.writesTo = "drive";

    await file();

    expect(m.events).toContain("upload:records-folder");
    expect(m.events).toContain("upload:public-record");
  });
});
