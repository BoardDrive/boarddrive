import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { brandLogoVersion } from "./brand-logo";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const { state } = vi.hoisted(() => ({ state: { logo: null as string | null } }));
vi.mock("@/lib/tenant", () => ({ getTenantId: async () => "t1" }));
vi.mock("@/lib/settings", () => ({ getTenantSetting: async () => state.logo }));

const { GET } = await import("@/app/api/config/brand-logo/route");
const get = (v?: string) =>
  GET(new NextRequest(`http://x/api/config/brand-logo${v ? `?v=${v}` : ""}`));

beforeEach(() => {
  state.logo = PNG;
});

describe("GET /api/config/brand-logo", () => {
  it("serves the image, cached for good under its own version", async () => {
    const res = await get(brandLogoVersion(PNG));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString("hex")).toBe("89504e47");
  });

  it("serves the current image uncached for an old version", async () => {
    const res = await get("0000000000000000");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-cache");
  });

  it("404s when the district has no logo", async () => {
    state.logo = null;
    expect((await get()).status).toBe(404);
  });
});
