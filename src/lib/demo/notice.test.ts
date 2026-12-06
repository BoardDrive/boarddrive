import { describe, expect, it, vi } from "vitest";
import {
  demoFeatureForPath,
  isDemoReachable,
  isDemoRoute,
  onDemoNotice,
  showDemoNotice,
} from "./notice";

describe("which links the demo can follow", () => {
  it("accepts the builder, item editor and viewer", () => {
    expect(isDemoRoute("/demo")).toBe(true);
    expect(isDemoRoute("/demo/meetings/m1/edit")).toBe(true);
    expect(isDemoRoute("/demo/meetings/m1/items/i1")).toBe(true);
    expect(isDemoRoute("/demo/meetings/m1")).toBe(true);
  });

  it("refuses the rest of the product", () => {
    for (const path of [
      "/demo/dashboard",
      "/demo/archive",
      "/demo/admin/settings/meeting",
      "/demo/meetings/m1/minutes-review",
      "/demo/meetings/m1/summary-maker",
      "/dashboard",
    ]) {
      expect(isDemoReachable(path)).toBe(false);
    }
  });

  it("lets a visitor leave for signup", () => {
    expect(isDemoReachable("/signup")).toBe(true);
  });

  it("names the destination in the dialog", () => {
    expect(demoFeatureForPath("/demo/dashboard")).toBe("The dashboard");
    expect(demoFeatureForPath("/demo/meetings/m1/minutes-review")).toBe("Minutes");
    expect(demoFeatureForPath("/admin/settings/meeting")).toBe("District settings");
    expect(demoFeatureForPath("/demo/whatever")).toBe("That page");
  });
});

describe("notices", () => {
  it("holds a notice raised before the dialog subscribes", () => {
    showDemoNotice({ kind: "elsewhere", feature: "The dashboard" });
    const fn = vi.fn();
    const off = onDemoNotice(fn);
    expect(fn).toHaveBeenCalledWith({ kind: "elsewhere", feature: "The dashboard" });
    off();
  });
});
