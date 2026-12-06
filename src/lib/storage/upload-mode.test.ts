import { describe, expect, it } from "vitest";
import { resolveUploadMode, isDrivePickerVisible } from "./upload-mode";

describe("resolveUploadMode", () => {
  it("uses hosted when writes are hosted, even if Drive is already connected", () => {
    expect(
      resolveUploadMode({
        fileWritesTo: "hosted",
        hostedStorageConfigured: true,
        googleDriveConfigured: true,
      })
    ).toBe("hosted");
  });

  it("uses Drive only when writes are explicitly drive and Drive is configured", () => {
    expect(
      resolveUploadMode({
        fileWritesTo: "drive",
        hostedStorageConfigured: true,
        googleDriveConfigured: true,
      })
    ).toBe("drive");
  });

  it("does not send hosted districts to Drive setup when Blob is missing", () => {
    expect(
      resolveUploadMode({
        fileWritesTo: "hosted",
        hostedStorageConfigured: false,
        googleDriveConfigured: false,
      })
    ).toBe("blocked-hosted");
  });

  it("treats unknown writes as hosted so a failed config fetch is not Drive setup", () => {
    expect(
      resolveUploadMode({
        fileWritesTo: null,
        hostedStorageConfigured: false,
        googleDriveConfigured: true,
      })
    ).toBe("blocked-hosted");
  });

  it("blocks Drive writes when Drive is not configured", () => {
    expect(
      resolveUploadMode({
        fileWritesTo: "drive",
        hostedStorageConfigured: true,
        googleDriveConfigured: false,
      })
    ).toBe("blocked-drive");
  });
});

describe("isDrivePickerVisible", () => {
  it("shows the picker on hosted writes, with no district Shared Drive", () => {
    // The Picker is a SOURCE, not a destination: it reads the user's own Drive
    // under the drive.file grant the pick itself confers, and the server stores
    // the result in Blob. A hosted district with no Drive setup is exactly who
    // this is for — it saves them downloading from Drive to re-upload by hand.
    expect(
      isDrivePickerVisible({
        fileWritesTo: "hosted",
        googleDriveConfigured: false,
        pickerReady: true,
      })
    ).toBe(true);
  });

  it("shows the picker when writes are Drive and the Shared Drive is configured", () => {
    expect(
      isDrivePickerVisible({
        fileWritesTo: "drive",
        googleDriveConfigured: true,
        pickerReady: true,
      })
    ).toBe(true);
  });

  it("hides it on Drive writes with no Shared Drive — nowhere to put the copy", () => {
    // Only the Drive-writes branch consults googleDriveConfigured, because only
    // it places the file into the district Shared Drive.
    expect(
      isDrivePickerVisible({
        fileWritesTo: "drive",
        googleDriveConfigured: false,
        pickerReady: true,
      })
    ).toBe(false);
  });

  it("hides it whenever the Picker itself cannot run", () => {
    // No platform Picker API key / app id — nothing to open, on either mode.
    for (const fileWritesTo of ["hosted", "drive"] as const) {
      expect(
        isDrivePickerVisible({
          fileWritesTo,
          googleDriveConfigured: true,
          pickerReady: false,
        })
      ).toBe(false);
    }
  });
});
