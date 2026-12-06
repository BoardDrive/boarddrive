import { describe, expect, it } from "vitest";
import { brandLogoSrc, brandLogoVersion, isBrandLogoUrl, parseImageDataUrl } from "./brand-logo";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

describe("brand logo", () => {
  it("turns a stored data URL into a versioned, tenant-prefixed URL", () => {
    const src = brandLogoSrc(PNG, "lhs")!;
    expect(src).toBe(`/lhs/api/config/brand-logo?v=${brandLogoVersion(PNG)}`);
    expect(brandLogoSrc(PNG, null)).toBe(`/api/config/brand-logo?v=${brandLogoVersion(PNG)}`);
  });

  it("changes the URL when the image changes", () => {
    expect(brandLogoSrc(PNG, "a")).not.toBe(brandLogoSrc("data:image/png;base64,AAAA", "a"));
  });

  it("passes an ordinary URL or nothing through unchanged", () => {
    expect(brandLogoSrc("https://example.org/logo.png", "a")).toBe("https://example.org/logo.png");
    expect(brandLogoSrc(null, "a")).toBeNull();
    expect(brandLogoSrc("", "a")).toBeNull();
  });

  it("decodes the image bytes and type", () => {
    const img = parseImageDataUrl(PNG)!;
    expect(img.mime).toBe("image/png");
    expect(img.bytes.subarray(0, 4).toString("hex")).toBe("89504e47");
    expect(parseImageDataUrl("data:text/html;base64,PGI+")).toBeNull();
  });

  it("recognises its own URLs, so a settings save can ignore them", () => {
    expect(isBrandLogoUrl(brandLogoSrc(PNG, "lhs")!)).toBe(true);
    expect(isBrandLogoUrl(brandLogoSrc(PNG, null)!)).toBe(true);
    expect(isBrandLogoUrl(PNG)).toBe(false);
    expect(isBrandLogoUrl("")).toBe(false);
    expect(isBrandLogoUrl("https://evil.example/api/config/brand-logo?v=0123456789abcdef")).toBe(false);
  });
});
