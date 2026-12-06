import { describe, expect, it } from "vitest";
import { webVitalsRoute } from "./web-vitals-route";

const ID = "3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b";

describe("webVitalsRoute", () => {
  it("strips the district slug", () => {
    expect(webVitalsRoute("/lhs/dashboard")).toBe("/dashboard");
    expect(webVitalsRoute("/lhs/archive")).toBe("/archive");
  });

  it("keeps the bare slug, which cannot be told apart from an unslugged page", () => {
    // The proxy serves the public archive there, so Speed Insights reports it
    // as its own route too.
    expect(webVitalsRoute("/lhs")).toBe("/lhs");
  });

  it("replaces meeting and item ids", () => {
    expect(webVitalsRoute(`/lhs/meetings/${ID}`)).toBe("/meetings/[id]");
    expect(webVitalsRoute(`/lhs/meetings/${ID}/edit`)).toBe("/meetings/[id]/edit");
    expect(webVitalsRoute(`/lhs/meetings/${ID}/items/${ID}`)).toBe(
      "/meetings/[id]/items/[itemId]"
    );
  });

  it("replaces a uuid anywhere else", () => {
    expect(webVitalsRoute(`/lhs/admin/users/${ID}`)).toBe("/admin/users/[id]");
  });

  it("leaves reserved top-level paths alone", () => {
    expect(webVitalsRoute("/platform/tenants")).toBe("/platform/tenants");
  });
});
