import { describe, expect, it } from "vitest";
import { settingsPanelFromPathname } from "./settings-modal-context";

describe("settingsPanelFromPathname", () => {
  it("maps the known settings routes, including a tenant prefix", () => {
    expect(settingsPanelFromPathname("/admin/users")).toBe("users");
    expect(settingsPanelFromPathname("/dev/admin/settings/billing")).toBe("billing");
    expect(settingsPanelFromPathname("/admin/prompts")).toBe("prompts");
  });

  it("folds unknown admin paths into the meeting panel", () => {
    expect(settingsPanelFromPathname("/admin")).toBe("meeting");
    expect(settingsPanelFromPathname("/dev/admin/settings")).toBe("meeting");
  });

  it("leaves the sign-in logging test page alone", () => {
    expect(settingsPanelFromPathname("/admin/auth-test")).toBeNull();
    expect(settingsPanelFromPathname("/dev/admin/auth-test")).toBeNull();
    expect(settingsPanelFromPathname("/admin/auth-test/extra")).toBeNull();
  });
});
