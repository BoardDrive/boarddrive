import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The page reads this route through `createApi().settings.agendaEmail()`, whose
 * `request()` helper returns `json.data`. A route that answers `{ address }`
 * therefore reads as `undefined` on the page — which rendered as "no receiving
 * domain is configured" for a district that had one. The property under test is
 * the envelope, not the address.
 */

const m = vi.hoisted(() => ({
  requireRole: vi.fn(),
  getTenantId: vi.fn(async () => "t1" as string | null),
  getTenantSlug: vi.fn(async () => "lhs" as string | null),
  getIntakeAddress: vi.fn(async (_t: string, _s: string) => "agenda+lhs.tok@add.example.com" as string | null),
}));

vi.mock("@/lib/api-auth", () => ({ requireRole: m.requireRole }));
vi.mock("@/lib/tenant", () => ({ getTenantId: m.getTenantId, getTenantSlug: m.getTenantSlug }));
vi.mock("@/lib/agenda-intake/token", () => ({ getIntakeAddress: m.getIntakeAddress }));

const { GET } = await import("./route");

beforeEach(() => {
  vi.clearAllMocks();
  m.requireRole.mockResolvedValue({ user: { id: "u1", role: "SUPERUSER" } });
  m.getTenantId.mockResolvedValue("t1");
  m.getTenantSlug.mockResolvedValue("lhs");
  m.getIntakeAddress.mockResolvedValue("agenda+lhs.tok@add.example.com");
});

describe("GET /api/settings/agenda-email", () => {
  it("wraps the address in `data`, which is what the client helper unwraps", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { address: "agenda+lhs.tok@add.example.com" } });
  });

  it("answers a null address, still wrapped, when the deployment has no receiving domain", async () => {
    m.getIntakeAddress.mockResolvedValue(null);
    expect(await (await GET()).json()).toEqual({ data: { address: null } });
  });

  it("asks the district's own tenant and slug", async () => {
    await GET();
    expect(m.getIntakeAddress).toHaveBeenCalledWith("t1", "lhs");
  });

  it("refuses a caller who is not a superuser or the platform admin", async () => {
    const denied = new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
    m.requireRole.mockResolvedValue({ response: denied });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(m.getIntakeAddress).not.toHaveBeenCalled();
  });

  it("answers 400 when there is no district context", async () => {
    m.getTenantSlug.mockResolvedValue(null);
    expect((await GET()).status).toBe(400);
  });

  it("answers 500, not an empty address, when building it fails", async () => {
    m.getIntakeAddress.mockRejectedValue(new Error("db down"));
    const res = await GET();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/could not build/i);
  });
});
