import { describe, expect, it, vi } from "vitest";

vi.mock("./db/tenant-db", () => ({ getTenantDb: vi.fn() }));
vi.mock("./api-auth", () => ({ requireRole: vi.fn() }));

import { findMeeting, readJson } from "./api-helpers";
import type { TenantDatabase } from "./db/tenant-db";

function jsonRequest(body: string) {
  return new Request("http://x/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

describe("readJson", () => {
  it("returns the parsed body", async () => {
    const result = await readJson(jsonRequest('{"title":"Budget"}'));
    expect(result).toEqual({ body: { title: "Budget" } });
  });

  it("answers 400 for a malformed body instead of throwing", async () => {
    const result = await readJson(jsonRequest("{not json"));
    expect("response" in result).toBe(true);
    if (!("response" in result)) return;
    expect(result.response.status).toBe(400);
    expect(await result.response.json()).toEqual({ error: "Invalid JSON" });
  });

  it("answers 400 for an empty body", async () => {
    const result = await readJson(jsonRequest(""));
    expect("response" in result && result.response.status).toBe(400);
  });
});

describe("findMeeting", () => {
  function dbReturning(row: unknown) {
    const findFirst = vi.fn().mockResolvedValue(row);
    return { db: { query: { meetings: { findFirst } } } as unknown as TenantDatabase, findFirst };
  }

  it("returns the meeting with only the requested columns asked for", async () => {
    const { db, findFirst } = dbReturning({ id: "m1", status: "DRAFT" });
    const result = await findMeeting(db, "m1", { id: true, status: true });
    expect(result).toEqual({ meeting: { id: "m1", status: "DRAFT" } });
    expect(findFirst.mock.calls[0][0].columns).toEqual({ id: true, status: true });
  });

  it("answers the standard 404 when the meeting does not exist", async () => {
    const { db } = dbReturning(undefined);
    const result = await findMeeting(db, "missing", { id: true });
    expect("response" in result).toBe(true);
    if (!("response" in result)) return;
    expect(result.response.status).toBe(404);
    expect(await result.response.json()).toEqual({ error: "Meeting not found" });
  });
});
