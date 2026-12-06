import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.fn();
vi.mock("@/lib/auth", () => ({ auth: () => authMock() }));

import { refuseDriveGrantWhileImpersonating } from "./impersonation-guard";

beforeEach(() => authMock.mockReset());

describe("refuseDriveGrantWhileImpersonating", () => {
  it("refuses with a 403 while the session is an impersonation", async () => {
    authMock.mockResolvedValue({ user: { id: "target", impersonator: { email: "admin@example.com" } } });
    const res = await refuseDriveGrantWhileImpersonating();
    expect(res?.status).toBe(403);
    expect((await res!.json()).error).toMatch(/acting as someone else/);
  });

  it("lets an ordinary session through", async () => {
    authMock.mockResolvedValue({ user: { id: "u1" } });
    expect(await refuseDriveGrantWhileImpersonating()).toBeNull();
  });

  it("lets a missing session through: the caller's own auth check decides that", async () => {
    authMock.mockResolvedValue(null);
    expect(await refuseDriveGrantWhileImpersonating()).toBeNull();
  });
});
