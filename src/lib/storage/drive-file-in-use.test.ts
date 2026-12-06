import { describe, expect, it, vi } from "vitest";
import { getTableColumns } from "drizzle-orm";

vi.mock("@/lib/db/tenant-db", () => ({}));

const { meetings } = await import("@/lib/db/schema");
const { driveFileInUse, MEETING_DRIVE_ID_COLUMNS } = await import("./drive-file-in-use");

type Found = { id: string } | undefined;
function fakeDb(found: { attachments?: Found; minutesFiles?: Found; minutesGoogleDocs?: Found } = {}) {
  const table = (row: Found) => ({ findFirst: async () => row });
  return {
    query: {
      attachments: table(found.attachments),
      minutesFiles: table(found.minutesFiles),
      minutesGoogleDocs: table(found.minutesGoogleDocs),
    },
  } as never;
}

const noArtifacts = Object.fromEntries(MEETING_DRIVE_ID_COLUMNS.map((c) => [c, null])) as never;

describe("driveFileInUse", () => {
  it("is false for a file nothing records (an abandoned upload)", async () => {
    expect(await driveFileInUse(fakeDb(), noArtifacts, "file-new")).toBe(false);
  });

  it("is true for another item's attachment in the same folder", async () => {
    expect(await driveFileInUse(fakeDb({ attachments: { id: "a1" } }), noArtifacts, "file-a")).toBe(true);
  });

  it("is true for an uploaded minutes file or a minutes Google Doc", async () => {
    expect(await driveFileInUse(fakeDb({ minutesFiles: { id: "m1" } }), noArtifacts, "f")).toBe(true);
    expect(await driveFileInUse(fakeDb({ minutesGoogleDocs: { id: "d1" } }), noArtifacts, "f")).toBe(true);
  });

  it("is true for each of the meeting's own generated files", async () => {
    for (const col of MEETING_DRIVE_ID_COLUMNS) {
      const meeting = { ...(noArtifacts as object), [col]: "file-gen" } as never;
      expect(await driveFileInUse(fakeDb(), meeting, "file-gen")).toBe(true);
    }
  });

  it("covers every Drive file id column on meetings", () => {
    // A new generated artifact column left out here would be deletable
    // through the ingest cleanup route.
    const driveIdColumns = Object.keys(getTableColumns(meetings)).filter((k) => k.endsWith("DriveId"));
    expect([...MEETING_DRIVE_ID_COLUMNS].sort()).toEqual(driveIdColumns.sort());
  });
});
