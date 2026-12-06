import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { configureTenantBackups, createNeonProject } from "./api";

/**
 * Automatic snapshots on a new district's database.
 *
 * The property worth pinning down is the failure direction: Neon's scheduled
 * snapshots are a beta on paid plans, so the schedule call can be refused on an
 * org where provisioning itself works fine. If that refusal ever became fatal,
 * creating a district would fail after the project, the migrations and the seed
 * had already run — the worst possible place to stop.
 */

interface Call {
  url: string;
  method: string;
  body: unknown;
}

let calls: Call[];

function mockNeon(handler: (url: string, method: string) => { status?: number; json?: unknown }) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const { status = 200, json = {} } = handler(url, method);
    return new Response(JSON.stringify(json), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
}

beforeEach(() => {
  calls = [];
  vi.stubEnv("NEON_API_KEY", "test-key");
  vi.stubEnv("NEON_REGION", "aws-us-east-1");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("configureTenantBackups", () => {
  it("PUTs a daily schedule on the branch it was handed", async () => {
    mockNeon(() => ({}));

    const branchId = await configureTenantBackups("proj-1", "br-known");

    expect(branchId).toBe("br-known");
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].url).toContain("/projects/proj-1/branches/br-known/backup_schedule");
    const schedule = (calls[0].body as { schedule: { frequency: string; hour: number; retention_seconds: number }[] })
      .schedule;
    expect(schedule).toHaveLength(1);
    expect(schedule[0].frequency).toBe("daily");
    expect(schedule[0].hour).toBeGreaterThanOrEqual(0);
    expect(schedule[0].hour).toBeLessThanOrEqual(23);
    // Neon's own bounds: 1 hour to 35 days. Outside them the PUT is rejected
    // and every new district silently ends up with no snapshots at all.
    expect(schedule[0].retention_seconds).toBeGreaterThanOrEqual(3600);
    expect(schedule[0].retention_seconds).toBeLessThanOrEqual(3_024_000);
  });

  it("looks up the default branch when it wasn't handed one", async () => {
    mockNeon((url) =>
      url.endsWith("/branches")
        ? { json: { branches: [{ id: "br-child" }, { id: "br-root", default: true }] } }
        : {}
    );

    expect(await configureTenantBackups("proj-2")).toBe("br-root");
    expect(calls[1].url).toContain("/branches/br-root/backup_schedule");
  });

  it("swallows a refusal from Neon — a district without snapshots still works", async () => {
    mockNeon((_url, method) =>
      method === "PUT" ? { status: 403, json: { message: "not available on this plan" } } : {}
    );

    await expect(configureTenantBackups("proj-3", "br-1")).resolves.toBe("br-1");
  });
});

describe("createNeonProject", () => {
  it("schedules backups on the branch Neon just created", async () => {
    mockNeon((url) =>
      url.endsWith("/projects")
        ? {
            json: {
              project: { id: "proj-9" },
              branch: { id: "br-9" },
              connection_uris: [{ connection_uri: "postgres://u:p@host/neondb" }],
              operations: [],
            },
          }
        : {}
    );

    const created = await createNeonProject("bd-example");

    expect(created).toEqual({
      projectId: "proj-9",
      connectionUri: "postgres://u:p@host/neondb",
      branchId: "br-9",
    });
    // No extra branch lookup — creation already said which branch it made.
    expect(calls.map((c) => c.method)).toEqual(["POST", "PUT"]);
    expect(calls[1].url).toContain("/projects/proj-9/branches/br-9/backup_schedule");
  });

  it("still returns a usable project when the schedule is refused", async () => {
    mockNeon((url, method) => {
      if (url.endsWith("/projects")) {
        return {
          json: {
            project: { id: "proj-10" },
            branch: { id: "br-10" },
            connection_uris: [{ connection_uri: "postgres://u:p@host/neondb" }],
            operations: [],
          },
        };
      }
      return method === "PUT" ? { status: 403, json: { message: "beta" } } : {};
    });

    const created = await createNeonProject("bd-example");
    expect(created.projectId).toBe("proj-10");
    expect(created.connectionUri).toBe("postgres://u:p@host/neondb");
  });
});
