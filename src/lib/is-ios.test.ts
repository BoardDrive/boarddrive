import { describe, expect, it } from "vitest";
import { isIosDevice } from "./is-ios";

const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";

describe("isIosDevice", () => {
  it("recognises browsers that name the device in the UA", () => {
    const cases = [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/121.0 Mobile/15E148 Safari/605.1.15",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/604.1",
      "Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1",
    ];
    for (const userAgent of cases) {
      expect(isIosDevice({ userAgent, platform: "iPhone", maxTouchPoints: 5 }), userAgent).toBe(true);
    }
  });

  // Every browser on iOS is WebKit, so desktop-site mode changes the UA it
  // sends without changing the PDF behaviour the viewer is branching on.
  it("recognises desktop-site mode, which swaps the UA for a Mac one", () => {
    expect(isIosDevice({ userAgent: MAC_UA, platform: "iPhone", maxTouchPoints: 5 })).toBe(true);
    expect(isIosDevice({ userAgent: MAC_UA, platform: "iPad", maxTouchPoints: 5 })).toBe(true);
    // Some builds rewrite platform too; touch support is the remaining tell.
    expect(isIosDevice({ userAgent: MAC_UA, platform: "MacIntel", maxTouchPoints: 5 })).toBe(true);
  });

  it("does not mistake a real desktop for iOS", () => {
    expect(isIosDevice({ userAgent: MAC_UA, platform: "MacIntel", maxTouchPoints: 0 })).toBe(false);
    expect(
      isIosDevice({
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        platform: "Win32",
        maxTouchPoints: 0,
      })
    ).toBe(false);
    // A Windows touchscreen laptop is still not iOS.
    expect(
      isIosDevice({
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        platform: "Win32",
        maxTouchPoints: 10,
      })
    ).toBe(false);
    expect(
      isIosDevice({
        userAgent:
          "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
        platform: "Linux armv8l",
        maxTouchPoints: 5,
      })
    ).toBe(false);
  });

  it("tolerates a navigator that omits the deprecated fields", () => {
    expect(isIosDevice({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" })).toBe(true);
    expect(isIosDevice({ userAgent: MAC_UA })).toBe(false);
  });
});
