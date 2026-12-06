import { afterEach, describe, expect, it, vi } from "vitest";
import { findProjectByEndpoint, neonEndpointIdFromUrl } from "./api";

/**
 * Finding this install's Neon project from its connection string, so a
 * self-hosted install needs only an API key, not the project id as well.
 */

describe("neonEndpointIdFromUrl", () => {
  it("reads the endpoint from a pooled or direct Neon URL", () => {
    expect(neonEndpointIdFromUrl("postgresql://u:p@ep-cool-sky-a1b2c3d4-pooler.c-7.us-east-1.aws.neon.tech/db")).toBe(
      "ep-cool-sky-a1b2c3d4"
    );
    expect(neonEndpointIdFromUrl("postgresql://u:p@ep-cool-sky-a1b2c3d4.us-east-2.aws.neon.tech/db?sslmode=require")).toBe(
      "ep-cool-sky-a1b2c3d4"
    );
  });

  it("is null for anything that is not Neon", () => {
    expect(neonEndpointIdFromUrl("postgresql://u:p@localhost:5432/db")).toBeNull();
    expect(neonEndpointIdFromUrl("not a url")).toBeNull();
    expect(neonEndpointIdFromUrl(undefined)).toBeNull();
  });
});

describe("findProjectByEndpoint", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubNeon(routes: Record<string, { status: number; body?: unknown }>) {
    const calls: { path: string; auth: string | null }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const path = url.replace("https://console.neon.tech/api/v2", "");
      calls.push({ path, auth: new Headers(init?.headers).get("authorization") });
      const hit = routes[path] ?? { status: 404 };
      return new Response(JSON.stringify(hit.body ?? {}), { status: hit.status });
    });
    return calls;
  }

  it("searches the key's own projects and its organizations' projects", async () => {
    const calls = stubNeon({
      "/projects?limit=50": { status: 200, body: { projects: [{ id: "own-1" }] } },
      "/users/me/organizations": { status: 200, body: { organizations: [{ id: "org-vercel" }] } },
      "/projects?limit=50&org_id=org-vercel": { status: 200, body: { projects: [{ id: "vercel-1" }] } },
      "/projects/vercel-1/endpoints/ep-a": { status: 200, body: { endpoint: { id: "ep-a" } } },
    });
    await expect(findProjectByEndpoint("ep-a", "napi_k")).resolves.toBe("vercel-1");
    expect(calls.every((c) => c.auth === "Bearer napi_k")).toBe(true);
  });

  it("skips lists a kind of key may not read", async () => {
    stubNeon({
      "/projects?limit=50": { status: 200, body: { projects: [{ id: "p1" }] } },
      "/users/me/organizations": { status: 403 },
      "/projects/p1/endpoints/ep-a": { status: 200 },
    });
    await expect(findProjectByEndpoint("ep-a", "napi_k")).resolves.toBe("p1");
  });

  it("is null when no visible project has the endpoint", async () => {
    stubNeon({ "/projects?limit=50": { status: 200, body: { projects: [{ id: "p1" }] } } });
    await expect(findProjectByEndpoint("ep-a", "napi_k")).resolves.toBeNull();
  });

  it("throws on a key Neon refuses", async () => {
    stubNeon({ "/projects?limit=50": { status: 401 } });
    await expect(findProjectByEndpoint("ep-a", "napi_bad")).rejects.toThrow(/did not accept/);
  });
});
