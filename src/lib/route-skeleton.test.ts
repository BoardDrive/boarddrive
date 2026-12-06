import { describe, expect, it } from "vitest";
import {
  getRouteSkeletonKind,
  progressWaitsForContent,
  routeRendersNoServerData,
} from "./route-skeleton";
import { progressShouldAwait } from "./route-skeleton";

describe("routeRendersNoServerData", () => {
  it("covers both editors, which are client shells fed by /edit-data", () => {
    expect(routeRendersNoServerData("/meetings/m1/edit")).toBe(true);
    expect(routeRendersNoServerData("/meetings/m1/items/i1")).toBe(true);
  });

  it("sees through a tenant slug", () => {
    expect(routeRendersNoServerData("/acme/meetings/m1/edit")).toBe(true);
    expect(routeRendersNoServerData("/acme/meetings/m1/items/i1")).toBe(true);
  });

  it("leaves server-rendered routes to flush as they always did", () => {
    // Each of these renders tenant data the router cache can hold stale, so a
    // navigation into one must cash in any pending invalidation.
    expect(routeRendersNoServerData("/dashboard")).toBe(false);
    expect(routeRendersNoServerData("/archive")).toBe(false);
    expect(routeRendersNoServerData("/meetings/m1")).toBe(false);
    expect(routeRendersNoServerData("/admin/settings/meeting")).toBe(false);
  });
});

describe("minutes edit skeleton", () => {
  it("gets the boot skeleton, with or without a tenant slug", () => {
    expect(getRouteSkeletonKind("/meetings/m1/minutes-review")).toBe("minutes-edit");
    expect(getRouteSkeletonKind("/acme/meetings/m1/minutes-review")).toBe("minutes-edit");
  });

  it("holds the progress bar until the page signals ready, like the other editors", () => {
    expect(progressWaitsForContent("/meetings/m1/minutes-review")).toBe(true);
    expect(progressWaitsForContent("/meetings/m1/edit")).toBe(true);
    expect(progressWaitsForContent("/meetings/m1/items/i1")).toBe(true);
  });
});

describe("progressShouldAwait", () => {
  it("waits for a page that is not on screen yet", () => {
    expect(progressShouldAwait("/lhs/meetings/m1/edit", null, "/lhs/dashboard")).toBe(true);
    expect(progressShouldAwait("/lhs/meetings/m1/edit", "/dashboard", "/lhs/dashboard")).toBe(true);
  });

  it("does not wait for the page on screen that already reported ready (a late start)", () => {
    expect(
      progressShouldAwait("/lhs/meetings/m1/edit", "/meetings/m1/edit", "/lhs/meetings/m1/edit")
    ).toBe(false);
  });

  it("waits again when the ready page is not the one on screen", () => {
    expect(
      progressShouldAwait("/lhs/meetings/m1/edit", "/meetings/m1/edit", "/lhs/dashboard")
    ).toBe(true);
  });
});
