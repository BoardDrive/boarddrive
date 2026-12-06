import { describe, expect, it } from "vitest";
import {
  anonymousMayReach,
  effectiveArchiveMode,
  alignPublicArchiveKeys,
  legacyHideFromPublicFor,
  maxArchiveMode,
  PUBLIC_ARCHIVE_MODES,
  storedArchiveMode,
  type PublicSurface,
} from "./public-archive";

const WITH_PORTAL = ["CORE_PORTAL", "CORE_PORTAL_PRO", "DEFAULT", "PRO"];
const NO_PORTAL = ["CORE", "CORE_PRO", "LITE"];

describe("storedArchiveMode", () => {
  it("uses the three-way setting when it holds a valid value", () => {
    for (const mode of PUBLIC_ARCHIVE_MODES) {
      // Whatever the old switch says: the new key wins once saved.
      expect(storedArchiveMode(mode, "false")).toBe(mode);
      expect(storedArchiveMode(mode, "true")).toBe(mode);
    }
  });

  it("falls back to the old switch for a district that never saved it", () => {
    // This fallback is the whole migration: nothing is backfilled.
    expect(storedArchiveMode(null, "false")).toBe("full");
    expect(storedArchiveMode(null, "true")).toBe("hidden");
    expect(storedArchiveMode(undefined, null)).toBe("hidden");
    expect(storedArchiveMode("", undefined)).toBe("hidden");
  });

  it("keeps LITE hidden until it chooses a mode, whatever its old switch says", () => {
    // LITE's archive was never public on the old ladder; a "visible" row from
    // a time on DEFAULT must not publish it on deploy.
    expect(storedArchiveMode(null, "false", "LITE")).toBe("hidden");
    // Once it chooses, the choice stands (and is then capped by plan).
    expect(storedArchiveMode("pdf", "true", "LITE")).toBe("pdf");
    expect(storedArchiveMode(null, "false", "CORE")).toBe("full");
  });

  it("never widens on a corrupt value", () => {
    expect(storedArchiveMode("everything", "true")).toBe("hidden");
    expect(storedArchiveMode("FULL", null)).toBe("hidden");
  });
});

describe("maxArchiveMode", () => {
  it("allows the full portal only with the Portal add-on", () => {
    for (const plan of WITH_PORTAL) expect(maxArchiveMode(plan), plan).toBe("full");
    for (const plan of NO_PORTAL) expect(maxArchiveMode(plan), plan).toBe("pdf");
  });

  it("lets FREE choose the full portal (applied to its released meeting only)", () => {
    expect(maxArchiveMode("FREE")).toBe("full");
  });

  it("caps an unknown or absent plan at PDFs, never the full portal", () => {
    for (const plan of [undefined, null, "", "ENTERPRISE", "NONSENSE"]) {
      expect(maxArchiveMode(plan), String(plan)).toBe("pdf");
    }
  });
});

describe("effectiveArchiveMode", () => {
  it("caps a stored 'full' at 'pdf' without the Portal", () => {
    // Nothing is rewritten: buying the Portal again restores "full".
    for (const plan of NO_PORTAL) {
      expect(effectiveArchiveMode("full", plan), plan).toBe("pdf");
      expect(effectiveArchiveMode("pdf", plan), plan).toBe("pdf");
      expect(effectiveArchiveMode("hidden", plan), plan).toBe("hidden");
    }
  });

  it("honours every choice with the Portal", () => {
    for (const plan of WITH_PORTAL) {
      for (const mode of PUBLIC_ARCHIVE_MODES) {
        expect(effectiveArchiveMode(mode, plan), `${plan} ${mode}`).toBe(mode);
      }
    }
  });

  it("never raises a stored choice", () => {
    expect(effectiveArchiveMode("hidden", "CORE_PORTAL_PRO")).toBe("hidden");
    expect(effectiveArchiveMode("pdf", "CORE_PORTAL_PRO")).toBe("pdf");
  });
});

describe("anonymousMayReach", () => {
  const surfaces: PublicSurface[] = ["listing", "pdf", "full"];

  it("opens nothing when hidden", () => {
    for (const s of surfaces) expect(anonymousMayReach("hidden", s), s).toBe(false);
  });

  it("opens the tiles and the agenda PDF, and nothing else, in pdf mode", () => {
    expect(anonymousMayReach("pdf", "listing")).toBe(true);
    expect(anonymousMayReach("pdf", "pdf")).toBe(true);
    expect(anonymousMayReach("pdf", "full")).toBe(false);
  });

  it("opens everything under the full portal", () => {
    for (const s of surfaces) expect(anonymousMayReach("full", s), s).toBe(true);
  });
});

describe("legacyHideFromPublicFor", () => {
  it("keeps the old switch no wider than the district's choice", () => {
    // An older build knows only hidden or the whole archive, so PDF-only maps
    // to hidden — the narrower of the two.
    expect(legacyHideFromPublicFor("full")).toBe("false");
    expect(legacyHideFromPublicFor("pdf")).toBe("true");
    expect(legacyHideFromPublicFor("hidden")).toBe("true");
  });
});

describe("write validation", () => {
  it("accepts the three modes and clearing, and rejects anything else", async () => {
    const { validateTenantSettingValue, TENANT_WRITABLE_SETTING_KEYS } = await import("./settings");
    expect(TENANT_WRITABLE_SETTING_KEYS.has("publicArchiveMode")).toBe(true);
    for (const v of ["hidden", "pdf", "full", ""]) {
      expect(validateTenantSettingValue("publicArchiveMode", v), v).toBeNull();
    }
    for (const v of ["public", "FULL", "true"]) {
      expect(validateTenantSettingValue("publicArchiveMode", v), v).not.toBeNull();
    }
  });

  it("keeps the old switch writable but boolean, for the dual write", async () => {
    const { validateTenantSettingValue, TENANT_WRITABLE_SETTING_KEYS } = await import("./settings");
    expect(TENANT_WRITABLE_SETTING_KEYS.has("hideFromPublic")).toBe(true);
    expect(validateTenantSettingValue("hideFromPublic", "true")).toBeNull();
    expect(validateTenantSettingValue("hideFromPublic", "false")).toBeNull();
    expect(validateTenantSettingValue("hideFromPublic", "pdf")).not.toBeNull();
  });
});

describe("alignPublicArchiveKeys", () => {
  const get = (entries: [string, string][], key: string) => entries.find(([k]) => k === key)?.[1];

  it("derives the old switch from the mode, overriding a contradicting one", () => {
    const out = alignPublicArchiveKeys([["publicArchiveMode", "pdf"], ["hideFromPublic", "false"]]);
    expect(get(out, "hideFromPublic")).toBe("true");
    expect(get(alignPublicArchiveKeys([["publicArchiveMode", "full"]]), "hideFromPublic")).toBe("false");
  });

  it("derives the mode from the old switch for a client that only sends it", () => {
    expect(get(alignPublicArchiveKeys([["hideFromPublic", "false"]]), "publicArchiveMode")).toBe("full");
    expect(get(alignPublicArchiveKeys([["hideFromPublic", "true"]]), "publicArchiveMode")).toBe("hidden");
  });

  it("leaves unrelated batches and invalid values alone", () => {
    const batch: [string, string][] = [["districtName", "D"]];
    expect(alignPublicArchiveKeys(batch)).toEqual(batch);
    const bad: [string, string][] = [["publicArchiveMode", "everything"]];
    expect(alignPublicArchiveKeys(bad)).toEqual(bad);
  });
});
