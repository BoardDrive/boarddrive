import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { MINUTES_FROZEN_CODE, requireMinutesEditable } from "./frozen";

/**
 * The server half of the one-way door: once a meeting's minutes have been
 * exported to Google or finalized, every minutes write route refuses with a
 * 409 — including the autosave from a stale tab whose editor still looks live.
 * One row of either kind freezes the meeting; with neither, writes go through.
 */

const MEETING_ID = "22222222-2222-4222-8222-222222222222";

type Row = { id: string } | undefined;

/** A db whose two lookups answer with the given rows and record their WHERE. */
function fakeDb({ exported, finalized }: { exported?: Row; finalized?: Row }) {
  const wheres: Record<string, SQL> = {};
  const table = (name: string, row: Row) => ({
    findFirst: async (opts: { where: SQL; columns: Record<string, boolean> }) => {
      wheres[name] = opts.where;
      return row;
    },
  });
  const db = {
    query: {
      minutesGoogleDocs: table("minutesGoogleDocs", exported),
      minutesFinalized: table("minutesFinalized", finalized),
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { db: db as any, wheres };
}

describe("requireMinutesEditable", () => {
  it("lets the write through when the minutes are neither exported nor finalized", async () => {
    const { db } = fakeDb({});
    expect(await requireMinutesEditable(db, MEETING_ID)).toBeNull();
  });

  it("refuses with 409 once the minutes have moved to Google Docs", async () => {
    const { db } = fakeDb({ exported: { id: "doc-1" } });
    const res = await requireMinutesEditable(db, MEETING_ID);
    expect(res).not.toBeNull();
    expect(res!.status).toBe(409);
    const body = await res!.json();
    expect(body.code).toBe(MINUTES_FROZEN_CODE);
    expect(body.code).toBe("minutes-exported");
    expect(body.error).toMatch(/Google Docs/);
  });

  it("refuses with 409 once the minutes have been finalized", async () => {
    const { db } = fakeDb({ finalized: { id: "fin-1" } });
    const res = await requireMinutesEditable(db, MEETING_ID);
    expect(res).not.toBeNull();
    expect(res!.status).toBe(409);
    const body = await res!.json();
    expect(body.code).toBe("minutes-finalized");
    expect(body.error).toMatch(/finalized/);
  });

  it("reports the Google export when both doors have been closed", async () => {
    const { db } = fakeDb({ exported: { id: "doc-1" }, finalized: { id: "fin-1" } });
    const res = await requireMinutesEditable(db, MEETING_ID);
    expect(res!.status).toBe(409);
    expect((await res!.json()).code).toBe(MINUTES_FROZEN_CODE);
  });

  it("asks both tables about this meeting only", async () => {
    const { db, wheres } = fakeDb({});
    await requireMinutesEditable(db, MEETING_ID);
    const dialect = new PgDialect();
    for (const name of ["minutesGoogleDocs", "minutesFinalized"]) {
      expect(wheres[name], name).toBeDefined();
      const { sql, params } = dialect.sqlToQuery(wheres[name]);
      expect(sql).toContain('"meeting_id"');
      expect(params).toEqual([MEETING_ID]);
    }
  });
});
