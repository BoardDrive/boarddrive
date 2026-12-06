import { describe, expect, it } from "vitest";
import { validateTenantSettingValue } from "./settings";
import { publicVideoLink } from "./video-link";

describe("publicVideoLink", () => {
  it("names the services districts post recordings to", () => {
    expect(publicVideoLink("https://www.youtube.com/@district")?.service).toBe("YouTube");
    expect(publicVideoLink("https://m.youtube.com/@district")?.service).toBe("YouTube");
    expect(publicVideoLink("https://youtu.be/abc")?.service).toBe("YouTube");
    expect(publicVideoLink("https://vimeo.com/district")?.service).toBe("Vimeo");
    expect(publicVideoLink("https://drive.google.com/drive/folders/x")?.service).toBe("Google Drive");
  });

  it("keeps an unnamed host as a plain link", () => {
    expect(publicVideoLink("https://district.org/board/video")).toEqual({
      href: "https://district.org/board/video",
      service: null,
    });
  });

  it("does not name a lookalike host", () => {
    expect(publicVideoLink("https://youtube.com.evil.example/x")?.service).toBeNull();
    expect(publicVideoLink("https://notyoutube.com/x")?.service).toBeNull();
  });

  it("refuses anything that is not an http(s) link", () => {
    expect(publicVideoLink("javascript:alert(1)")).toBeNull();
    expect(publicVideoLink("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(publicVideoLink("https://user:pass@youtube.com/x")).toBeNull();
    expect(publicVideoLink("not a url")).toBeNull();
  });

  it("treats blank as unset", () => {
    expect(publicVideoLink("")).toBeNull();
    expect(publicVideoLink("   ")).toBeNull();
    expect(publicVideoLink(null)).toBeNull();
    expect(publicVideoLink(undefined)).toBeNull();
  });
});

describe("videoRecordingLink setting validation", () => {
  it("accepts http(s) links and blank", () => {
    expect(validateTenantSettingValue("videoRecordingLink", "https://youtube.com/@district")).toBeNull();
    expect(validateTenantSettingValue("videoRecordingLink", "")).toBeNull();
  });

  it("refuses a link that would run script on the public archive", () => {
    expect(validateTenantSettingValue("videoRecordingLink", "javascript:alert(1)")).not.toBeNull();
  });
});
